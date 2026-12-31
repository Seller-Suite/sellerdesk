# Native SellerDesk inbox: schema and semantics

> Status: PLAN. Specification only. Nothing is implemented, no migration is generated, and no database or live Meta call has been made.
> Scope: Phase 1 (P0) is the tables, semantics and REST API. Realtime push is Phase 2 (§3). P1 items are marked.
> Sources: repo facts were checked in `/Users/p0m072g/Documents/sellerdesk` on 2026-12-03. The storage pattern comes from the Ebat repo (`/Users/p0m072g/Documents/Ebat_dev-main`, `src/actions/fileUpload.ts`). Chatwoot (`/Users/p0m072g/Documents/chatwoot`) is a logic reference only.
> Tags: **[V]** verified in the repo; **[verify]** must be checked before build, with the gate named when one exists; **[proposal]** a default this spec picks; **[I]** an inference or judgement, not checked; **[SP-xx]** blocked by the spike of that ID in §6; **[goal]** a target, not a requirement.

## 0. Repo facts and decisions

**Repo facts [V, sellerdesk, 2026-12-03]**

- Tables that exist: `users`, `sessions`, `accounts`, `verifications` (`packages/database/src/schema/auth.ts`), each with `.enableRLS()` and no policy. Migrations `0000`–`0004` are in `packages/database/drizzle/`. No workspace, member, customer or inbox table exists yet.
- `users.id` is `uuid` (`auth.ts`). better-auth generates uuids because of `advanced.database.generateId: 'uuid'` (`apps/api/src/modules/auth/authService.ts`). A uuid foreign key from `workspace_members.user_id` therefore matches.
- Identity is **better-auth 1.7.29** with the `expo()` and `username()` plugins (`authService.ts`). Expo keeps the session in SecureStore through `expoClient` (`apps/expo/src/lib/authClient.ts`). There is no Supabase Auth code and no `@supabase/supabase-js` in any `package.json`. `supabase/` contains only `.temp/` and the `supabase` CLI appears in `apps/api/package.json`; the project does not run on Supabase (Q-3), so the CLI is unrelated tooling.
- Session reads today: `createSessionUserReader(getSession, { requireVerifiedEmail })` in `apps/api/src/modules/auth/utils.ts` calls `auth.api.getSession` with `disableCookieCache` and `disableRefresh`. The admin routes (`apps/api/src/modules/auth/admin/utils.ts`) pass `requireVerifiedEmail: true`; the workspace routes pass `false`, so any valid session passes (D-65). `authService.ts` enables `session.cookieCache` globally. `requireAuth` (`apps/api/src/middleware/requireAuth.ts`) wraps that reader, and the inbox adds `requireWorkspace` on top of it. `requireAuth` does not require a verified email (Q-DB-4).
- Stack: Drizzle ORM 0.45.4 with the `postgres` 4.2.0 driver and `prepare: false` (`packages/database/src/client.ts`); Hono 4.13.23; zod 4.6.6; ioredis 5.10.1; rate-limiter-flexible 11.5.0.
- Rate limiting: `apps/api/src/rateLimit/utils.ts` keeps counters in Redis and rethrows store errors. The auth limiter in `authService.ts` (`customStorage.consume`) catches a store error and returns `allowed: true`. Commit `af1e824` replaced a 503 with this bypass. Migration `0001` created a `rate_limits` table and `0004` dropped it. The Graph-call budget must fail closed and must not reuse this bypass.

**Decisions**

| ID    | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Basis                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| DB-1  | The API identity is the better-auth session. Every inbox route runs `requireWorkspace` over `getSession`. `workspace_members.user_id` is a uuid foreign key to `users.id`. The API does not verify Supabase JWTs.                                                                                                                                                                                                                                                                                                                                                                    | Repo facts (`auth.ts`, `authService.ts`)       |
| DB-2  | Postgres is the system of record, **hosted on Supabase for now** (answer to Q-30). Supabase is used only as the Postgres host: not for auth, storage or realtime. Connections go through the pooler with `prepare:false` (existing); the design uses row locks and `SKIP LOCKED` inside transactions only, never session-level advisory locks, `LISTEN/NOTIFY` or prepared statements. Attachments sit behind an `AttachmentStorage` interface whose default adapter is **S3-compatible** (Cloudflare R2 today, any S3 bucket by environment variables). Keys, not URLs, are stored. | User answer to Q-3; pattern from the Ebat repo |
| DB-3  | Realtime push is Phase 2 and uses an API-hosted SSE stream with Redis pub/sub (§3). Supabase Realtime is not used.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Q-3; SP-07 confirms native session transport   |
| DB-4  | RLS is enabled with no client policy on every tenant table (the existing `enableRLS()` pattern). Tenant isolation is the repository's `workspace_id` predicate. The API is expected to connect as table owner [SP-05]. Never `FORCE ROW LEVEL SECURITY`. There is no client policy anywhere.                                                                                                                                                                                                                                                                                         | `auth.ts`; SP-05                               |
| DB-5  | Every inbox and customer table uses `text` plus `check` for enums. The existing `user_role` `pgEnum` is unchanged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `auth.ts`                                      |
| DB-6  | `seq` is the global Postgres sequence `inbox_item_seq`. It is allocated inside the write transaction, after the per-conversation row lock (§2.1). It orders messages and timeline events within a conversation, and it is the unread and Needs Action cursor. It is never a global feed cursor.                                                                                                                                                                                                                                                                                      | §2.2                                           |
| DB-7  | An outbound send writes its `inbox_messages` row (`delivery_status = 'pending'`, with `seq`) and its `inbox_outbox` row in one transaction. The timeline reads message rows, so no pending arm is needed.                                                                                                                                                                                                                                                                                                                                                                            | §2.1                                           |
| DB-8  | One conversation per (workspace, channel, contact). An inbound message on a `resolved` or `snoozed` conversation sets it `open` in the same transaction. A seller reply on a `resolved` conversation does the same by default (Q-DB-5).                                                                                                                                                                                                                                                                                                                                              | Product default, pending confirmation          |
| DB-9  | The customer link lives on the contact (`customer_id` plus link columns). No `customer_channel_identities` table exists: a contact already is the channel identity, and one customer may own several contacts.                                                                                                                                                                                                                                                                                                                                                                       | §1.3                                           |
| DB-10 | Conversations carry no contact mirror columns. The list joins contacts and customers by primary key. `search_text` is the only denormalised search source.                                                                                                                                                                                                                                                                                                                                                                                                                           | §1.4, §2.8                                     |
| DB-11 | Not built: provider account and agent identity tables, a sync-state table, a reconciler, `provider_*_ref` columns, activity and system messages, and the origins `automation` and `system`. The Graph-call budget uses the existing Redis rate limiter, not a table (§0, Q-DB-18).                                                                                                                                                                                                                                                                                                   | Scope decision; migrations 0001 and 0004       |
| DB-12 | Workspaces are created self-serve by an authenticated user (creator becomes owner). Members join by emailed invitation (`workspace_invitations`) accepted by a verified account with the same email. The platform `users.role` grants nothing inside a workspace.                                                                                                                                                                                                                                                                                                                    | User answer to Q-5 ("plan all the tables")     |
| DB-13 | Workspace roles are `owner`, `admin`, `moderator`, `agent`. Routes check permissions from one code table (`08`). A platform admin has no access to workspace content (support is by screen-share call).                                                                                                                                                                                                                                                                                                                                                                              | User answers to Q-39 and Q-41                  |

**SP-05 status (2026-12-05): pending the platform owner.** Nobody has yet checked whether the role in the API's `DATABASE_URL` owns the tables or has `BYPASSRLS`, so DB-4 stays "expected". The owner runs this as the API's role on the target database and records the result here (never read `.env`): `select current_user, r.rolsuper, r.rolbypassrls, (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and c.relowner = r.oid) as owned_public_tables from pg_roles r where r.rolname = current_user;`. The `FND-05` test only checks that `relrowsecurity` is on for the new tables; the harness runs migrations and tests over one connection, so a non-owner-role test is still pending and does not depend on the answer. The CI half of SP-05 (plain Postgres service container, no Supabase) is answered by the `FND-03` CI job.

Routes: inbox API routes live under `/api/workspaces/:workspaceId/inbox/...`. Meta webhooks are unscoped: `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram`. The Instagram OAuth callback is `/integrations/meta/instagram/callback`.

## 1. Table specifications

**Conventions.** Every tenant table has `id uuid primary key default gen_random_uuid()`, `workspace_id uuid not null`, `created_at` and `updated_at` as `timestamptz not null default now()`, and RLS enabled with no client policy. Parent tables have `unique (workspace_id, id)` as the composite-FK target. Constraint names follow the repo pattern (for example `accounts_provider_account_unique`): `<table>_<cols>_unique`, `<table>_<rule>_check`, `<table>_<cols>_idx`. Class: S secret, P personal, B business config, I internal. Delete actions: CASCADE only for workspace-owned children; NO ACTION for member, customer and channel references, so a parent cannot be removed while a reference exists.

### 1.1 Tenancy

**`workspaces`** (FND; Class B, with two Class P columns, see the Class P note below). `billing_account_id uuid not null` FK → `billing_accounts` NO ACTION (`07` §4; the plan holder), index `(billing_account_id)`. The column is added by `ENT-01`, which runs after `FND-05` creates the table (`05`). `name text not null` check 1–120. `status text not null default 'active'` check (`active`, `deleting`). `timezone text not null default 'Asia/Kolkata'` (IANA validated by Zod at write; Q-DB-19). Business details (D-61): seven columns on this row, added by migration `0008` (`0008_loving_the_hood.sql`, PR-2 branch) and written by `POST /api/workspaces` in the same insert as the row; blank optional strings are stored as null. `business_category text not null default 'Other'` check `workspaces_business_category_length` (1–80 characters). The column stores free text: the screen suggests a list (`BUSINESS_CATEGORY_OPTIONS` in `@repo/contracts`) but a seller may type any label, which is stored as written. Migration `0009` replaced the original eight-value check and rewrote the old snake_case codes to readable labels. `country text not null default 'IN'` check `workspaces_country_format` (two upper-case letters, ISO 3166-1 alpha-2); the API also requires membership in the `COUNTRIES` list (249 ISO 3166-1 countries) in `@repo/contracts`. `currency text not null default 'INR'` check `workspaces_currency_format` (three upper-case letters, ISO 4217); the API also requires membership in the `CURRENCIES` list (156 ISO 4217 currencies, without precious-metal, fund and retired codes) in `@repo/contracts`. `description text null` check `workspaces_description_length` (1–1000). `website_url text null` check `workspaces_website_url_format` (at most 2048 characters, `http://` or `https://`, no spaces). `tax_id text null` check `workspaces_tax_id_length` (1–50; free text, deliberately not GSTIN-specific because the field is country-neutral). `company_email text null` check `workspaces_company_email_format` (at most 254 characters, one `@`, no spaces; the API parses it with the shared `emailAddressSchema`, which lower-cases it and rejects the undeliverable placeholder). The API requires `category`, `country` and `currency` explicitly; the column defaults only cover direct inserts and test fixtures. Whether the India and INR defaults stay is open (`06` Q-59). **Class P note:** `tax_id` and `company_email` are treated as Class P for logging, redaction and export or erasure. They are never written to `audit_events`, never returned by `GET /api/workspaces` (the selector names its columns explicitly), and any future `SELECT *`-style projection of `workspaces` must exclude them. Editing the business details after creation is not in PR-2; PR-2 adds no update route. Retention: teardown only (Q-DB-16). The details columns are deleted with the row, so there is no separate teardown step.

**`workspace_members`** (FND; Class P). `user_id uuid null` foreign key to `users(id)` ON DELETE RESTRICT. Check `removed_at is not null or user_id is not null`. Account deletion is blocked while any membership is active; after removal, detach the user from retained rows (Q-DB-15). `role text not null` check (`owner`, `admin`, `moderator`, `agent`; permissions per role are in `08` §1, in code, not in the database). `display_name text not null` check 1–120. `joined_at timestamptz not null default now()`. `removed_at timestamptz null`. Keys: `unique (workspace_id, id)`; partial unique `(workspace_id, user_id)` WHERE `removed_at is null`. Indexes: `(user_id)` (workspace switcher; the Phase 2 realtime policy lookup). Serves `requireWorkspace` on every request: membership and role where `removed_at is null`. The invariant "at least one active owner" is enforced in the service, inside a transaction that locks the `workspaces` row; there is no database constraint. Retention: soft removal only. Rows referenced by messages, reads, outbox or notes are never hard-deleted.

**`workspace_invitations`** (FND; Class P). `email text not null` (stored lower-cased and trimmed; check length ≤ 254). `role text not null` check (`admin`, `moderator`, `agent`; an owner is created only by workspace creation or ownership transfer). `token_hash text null`, `unique` (SHA-256 of a 32-byte random token; the raw token exists only in the email link and is never stored or logged). `invited_by_member_id uuid not null`, composite FK → `workspace_members` NO ACTION. `expires_at timestamptz not null` [proposal 7 days]. `accepted_at timestamptz null`. `accepted_by_user_id uuid null` FK → `users(id)` ON DELETE SET NULL. `revoked_at timestamptz null`. Keys: `unique (workspace_id, id)`; partial unique `(workspace_id, email)` WHERE `accepted_at is null and revoked_at is null` (one pending invite per email per workspace). Indexes: `(workspace_id, created_at desc)` (admin list). Retention: kept as history; `token_hash` is cleared on accept or revoke.

**Workspace lifecycle (answers Q-5; P0 scope).**

- **Create.** Self-serve and authenticated, limited by the `workspaces.max` of the caller's billing account, from its current subscription (`07` §5.1, D-64): `POST /api/workspaces` with the flat body `{ name, category, country, currency, description?, websiteUrl?, taxId?, companyEmail?, timezone? }` (D-61; no nested `profile`; no `planCode`, D-64) runs one transaction that ensures the caller's billing account (in the billing currency that `getBillingCurrency` gives for the request's `country` and `currency`; `07` A25), locks it, checks the limit, then inserts the workspace row with its business details (above) in the same insert. Blank optional strings count as not provided; `country` and `currency` are trimmed and upper-cased; `companyEmail` is checked by the shared `emailAddressSchema` (§1.1); `timezone` defaults to `Asia/Kolkata`. A missing or invalid required field returns 422 `validation_failed` with field messages. The same transaction also inserts an `owner` membership for the caller (`display_name` defaults to the user's name). A user may belong to several workspaces. Inbox writes will be controlled by the plan flag `inbox.enabled` (`07` §5.3, DEFERRED, D-64), with no separate allowlist.
- **Select.** `GET /api/workspaces` returns the caller's active memberships. The client stores the last selected workspace id per user on the device and falls back to the first membership; the server never trusts it (every request is checked against the path id).
- **Invite.** `POST /api/workspaces/:workspaceId/invitations` (`members.invite`) creates the row and sends the email through the existing mail module (`apps/api/src/modules/mail`, Maileroo; add a `workspaceInvitation` template next to `verification` and `signIn`). Re-inviting a pending email replaces the old row (revoke then insert, one transaction). `GET …/invitations` lists pending; `DELETE …/invitations/:invitationId` revokes.
- **Accept.** `POST /api/workspaces/invitations/accept` with `{ token }` requires a verified session whose email equals the invitation email; the route checks both itself, because `requireAuth` does not require verification (D-65, `05` FND-17). It hashes the token, checks not accepted, not revoked and not expired, then in one transaction inserts the membership (or reactivates a soft-removed one by clearing `removed_at`) and stamps `accepted_at`. Wrong email, expired, revoked or unknown token: the same 404 `invitation_invalid`, so tokens cannot be probed. An invited person without an account first signs in with an email code, which creates a verified session, then opens the link.
- **Manage members.** `PATCH …/members/:memberId` (role; `members.manage`; assignment rules in `08` §1.2: an owner can grant or remove any role, an admin only `moderator` and `agent`), `DELETE …/members/:memberId` (soft removal: sets `removed_at`), `POST …/members/me/leave`. Invariant: at least one active owner, checked in a transaction that locks the `workspaces` row. Removing a member does not delete their messages, reads or notes (rows are retained; Q-DB-15).
- **Workspace settings.** `PATCH /api/workspaces/:workspaceId` (name, timezone; `workspace.settings`). Delete or `deleting` teardown is out of P0 (Q-DB-16).
- **Audit.** Create, settings update, invite, accept, revoke, role change, removal and leave each write one `audit_events` row per action (no emails or tokens in the payload; ids only).
- **Platform admin.** The existing `users.role = 'admin'` is a platform role. It makes manual plan assignments and suspensions (`07` §6.2, DEFERRED) and grants no access to workspace content (Q-DB-20).

### 1.2 Channels and credentials

**`inbox_channels`** (Class B). `type text not null` check (`whatsapp`, `instagram`). `provider_identity_ref text not null` (WhatsApp `phone_number_id`; Instagram account id). `waba_id text null` (WhatsApp). `is_coexistence boolean not null default false` (WhatsApp only, check `not is_coexistence or type = 'whatsapp'`). Refresh from verified onboarding on reconnect. `display_name text not null` check 1–120. `handle text null`. `status text not null default 'connecting'` check (`connecting`, `connected`, `reauthorization_required`, `disconnected`, `error`). `status_reason text null` ≤ 200, safe text only. `quality_rating text null` (WhatsApp). `connected_at timestamptz null` (unread baseline). `last_health_at timestamptz null`. `version integer not null default 1`. Keys: `unique (workspace_id, id)`; `unique (type, provider_identity_ref)` globally, so one number or account cannot be claimed by two workspaces. A reconnect in the same workspace reuses the row. Index `(workspace_id, status)` serves the channel list and channel health. Disconnect sets `status` and deletes the credentials row in one transaction; the channel row is kept.

**`inbox_channel_credentials`** (Class S). `channel_id uuid not null`, composite FK `(workspace_id, channel_id)` → `inbox_channels` CASCADE. `access_token_enc text not null` (AES-256-GCM envelope; AAD `workspaceId|table|column|rowId`). `key_id text not null`. `token_expires_at timestamptz null` (Instagram long-lived token [SP-03]; WhatsApp value [SP-02]). `refreshed_at timestamptz null`. Keys: `unique (channel_id)`. Decrypt only inside `metaNative`. Never in DTOs, logs or payloads. Retention: deleted on disconnect, which destroys the token.

**`whatsapp_templates`** (Class B). `channel_id` composite FK → `inbox_channels` CASCADE. `name text not null` check 1–512. `language text not null`. `status text not null` check (`APPROVED`, `PENDING`, `REJECTED`, `PAUSED`, `DISABLED`; full set [SP-02]), stored uppercase. `category text null`. `components jsonb not null default '[]'` (Zod-validated at sync). `meta_template_id text null`. `last_synced_at timestamptz not null`. Keys: `unique (workspace_id, channel_id, name, language)`. Index `(workspace_id, channel_id, status)` serves the template picker and the send-time approval check. Sync is complete-or-fail: after a full paged fetch, one transaction upserts the set and deletes absent rows. A failed fetch changes nothing.

### 1.3 Contacts and customers

**`inbox_contacts`** (Class P). `channel_id uuid not null`, composite FK `(workspace_id, channel_id)` → `inbox_channels` NO ACTION (teardown deletes contacts first). `identity_ref text not null` (WhatsApp `wa_id` digits; Instagram IGSID). `phone_e164 text null` check `^\+[1-9][0-9]{6,14}$`. `identity_review_pending boolean not null default false` blocks provider sends to a WhatsApp contact until a held change has been verified and resolved. `display_name text null` ≤ 120, placeholder-filtered (`Unknown (IG: …)` and a name equal to the phone are stored as null). `handle text null` (Instagram username, lower case, no `@`). `profile_state text not null default 'unknown'` check (`unknown`, `resolved`, `unavailable`). `profile_attempts integer not null default 0`. `profile_next_attempt_at timestamptz null` (asynchronous Instagram profile fetch, fail-soft). `customer_id uuid null`, composite FK `(workspace_id, customer_id)` → `customers` NO ACTION. `customer_link_method text null` check (`explicit`, `reliable_identifier`). `customer_linked_by_member_id uuid null`, composite FK → `workspace_members` NO ACTION. `customer_linked_at timestamptz null`. Checks: `customer_id is null or (customer_link_method is not null and customer_linked_at is not null)`. Keys: `unique (workspace_id, id)`; `unique (workspace_id, channel_id, id)` (composite-FK target, so a conversation's contact must belong to its channel); `unique (workspace_id, channel_id, identity_ref)` (canonical). Indexes: partial `(workspace_id, customer_id)` WHERE `customer_id is not null` (customer panel, erasure fan-out); partial `(workspace_id, phone_e164)` WHERE not null (suggestion match, test 65); partial `(profile_next_attempt_at)` WHERE `profile_state = 'unknown'` (profile fetch queue). Retention: until erasure or teardown.

**`inbox_contact_aliases`** (Class P). `channel_id`, `contact_id`, composite FK `(workspace_id, channel_id, contact_id)` → `inbox_contacts(workspace_id, channel_id, id)` CASCADE. `alias_ref text not null` (BSUID-style [SP-01]). `alias_kind text not null` check (`bsuid`, `parent_bsuid`). Keys: `unique (workspace_id, channel_id, alias_ref)`. At ingest, check both namespaces before selecting a contact, under the channel lock (§2.1). If the supplied references resolve to more than one contact, hold the receipt; never merge them.

**`customers`** (customers module; Class P; the inbox reads it). `display_name text not null` check 1–120 (seller-owned; never copied from a provider). `phone_e164 text null` (same regex). `email text null` (lower case). `location_label text null`. `erased_at timestamptz null`. `version integer not null default 1`. Keys: `unique (workspace_id, id)`; partial unique `(workspace_id, phone_e164)` WHERE not null. Email uniqueness is open (Q-DB-14). Retention: until erasure or teardown.

**`tags`** (Class B). `name text not null` check 1–40. `name_key text not null` (NFKC, lower case). Keys: `unique (workspace_id, name_key)`. Not personal data. Retention: until teardown.

**`customer_tags`** (Class P). Primary key `(customer_id, tag_id)`. Composite FKs `(workspace_id, customer_id)` → `customers` CASCADE, `(workspace_id, tag_id)` → `tags` CASCADE, and `(workspace_id, created_by_member_id)` → `workspace_members` NO ACTION (nullable). Index `(workspace_id, tag_id)` serves the "customers with tag" filter.

**`customer_notes`** (Class P). `customer_id` composite FK → `customers` CASCADE. `author_member_id` composite FK → `workspace_members` NO ACTION, not null (the author survives removal). `body text not null` check 1–4000. Index `(workspace_id, customer_id, created_at desc, id desc)` serves the panel list. Hard-deleted on erasure.

### 1.4 Conversations and messages

**`inbox_conversations`** (Class P for `preview` and `search_text`; I otherwise). `channel_id` composite FK → `inbox_channels` CASCADE. `contact_id` composite FK `(workspace_id, channel_id, contact_id)` → `inbox_contacts(workspace_id, channel_id, id)` NO ACTION. `status text not null default 'open'` check (`open`, `pending`, `snoozed`, `resolved`); who sets `pending` and `snoozed` is open (Q-DB-7). `snoozed_until timestamptz null`. `priority text null` check (`low`, `medium`, `high`, `urgent`; P1). `assignee_member_id uuid null`, composite FK → `workspace_members` NO ACTION (P1). `labels text[] not null default '{}'` (P1). `sort_at timestamptz not null`: monotonic `greatest(sort_at, t)` over public messages; it never decreases. `last_incoming_at timestamptz null` (greatest accepted timestamp of public incoming messages; the window basis). `last_incoming_seq bigint not null default 0`. `last_human_reply_seq bigint not null default 0`. `needs_action_cleared_through_seq bigint not null default 0`. `needs_action_auto boolean not null default false`. `needs_action_manual boolean not null default false`. `needs_action boolean not null default false`. `needs_action_reason text null` check (`customer_waiting`, `manual`). `last_message_kind text null` check (`text`, `media`, `template`, `location`, `contact_card`, `unsupported`). `last_message_direction text null` check (`incoming`, `outgoing`). `last_message_preview text null` ≤ 120. `search_text text not null default ''` ≤ 600. `version integer not null default 1`.

- Conversation sequence columns use `0` as "no message yet". A read cursor is 0 only when no message precedes the member's baseline (§2.4, U1).
- Checks: `needs_action = ((needs_action_auto or needs_action_manual) and status in ('open','pending'))`; `needs_action_reason is null or needs_action`.
- Keys: `unique (workspace_id, id)`; `unique (workspace_id, channel_id, id)` (composite-FK target for messages); `unique (workspace_id, channel_id, contact_id)` (one thread per contact per channel).
- Indexes:
  - `(workspace_id, sort_at desc, id desc)`: All tab, default keyset, All count.
  - `(workspace_id, status, sort_at desc, id desc)`: Resolved tab, status filter, Resolved count.
  - partial `(workspace_id, sort_at desc, id desc)` WHERE `needs_action`: Needs Action tab and count.
  - `(workspace_id, channel_id, sort_at desc, id desc)`: channel filter.
  - `(workspace_id, assignee_member_id, sort_at desc, id desc)`: assignee filter (P1).
  - GIN `(labels)`: label filter (P1).
  - `(workspace_id, last_incoming_at)`: unread arm B range.
  - `(workspace_id, contact_id)`: contact-to-conversation fan-out for `search_text` refresh.
  - GIN `(search_text gin_trgm_ops)`: search. Needs `pg_trgm` in a custom migration. Test `btree_gin (workspace_id, search_text)` in SP-06 [I].
- Retention: until teardown or erasure. Erasure clears `last_message_preview` and `search_text` of linked conversations.

**`inbox_messages`** (Class P for `content`; I otherwise). `conversation_id uuid not null` and `channel_id uuid not null`, composite FK `(workspace_id, channel_id, conversation_id)` → `inbox_conversations(workspace_id, channel_id, id)` CASCADE. `seq bigint not null` (from `inbox_item_seq`; no default, always set explicitly). `provider_message_id text null` (WhatsApp `wamid`, Instagram `mid`; null while a send is pending). `provider_part_index integer not null default 0` check ≥ 0 (zero-based index in a WhatsApp `contacts[]` message; 0 for all other messages). `direction text not null` check (`incoming`, `outgoing`). `origin text not null` check (`customer`, `seller`, `native_echo`). `kind text not null` check (`text`, `media`, `template`, `location`, `contact_card`, `unsupported`). `is_private boolean not null default false`. `is_deleted boolean not null default false` (Instagram unsend; `content` is cleared). `delivery_status text null` check (`pending`, `sent`, `delivered`, `read`, `failed`). `provider_error_code text null` ≤ 64 (`SendFailureCode`). `sender_member_id uuid null`, composite FK → `workspace_members` NO ACTION. `client_message_id uuid null`. `request_hash text null` (SHA-256 hex of the canonical request, including sender member, conversation, privacy mode and payload; present exactly while the client id is present). `partial_delivery boolean not null default false` and `send_abandoned boolean not null default false` retain partial delivery and abandonment after outbox cleanup. `replay_expires_at timestamptz null` (terminal replay deadline; null while a provider attempt is unresolved or explicitly retryable without a deadline). `content text not null default ''` check `char_length(content) <= 10000`. `content_truncated boolean not null default false`. `provider_created_at timestamptz not null` (accepted timestamp for incoming (Q-DB-11 fallback in §2.3); local insert time for outgoing). `received_at timestamptz not null default now()` (ingest-lag metric). `version integer not null default 1`.

- Checks: `(direction = 'incoming') = (origin = 'customer')`; `not is_private or (direction = 'outgoing' and origin = 'seller')`; `(direction = 'outgoing' and not is_private and origin = 'seller') = (delivery_status is not null)` (echoes carry no delivery status); `not is_deleted or content = ''`.
- Keys: `unique (workspace_id, id)`; `unique (seq)` (global sequence); partial unique `(workspace_id, channel_id, provider_message_id, provider_part_index)` WHERE `provider_message_id is not null` (dedupe; Instagram ids are per channel); partial unique `(workspace_id, client_message_id)` WHERE `client_message_id is not null` (send/note idempotency and, if G15 confirms it, webhook correlation).
- Indexes:
  - `(conversation_id, seq desc)`: timeline keyset (messages arm) and thread head.
  - partial `(conversation_id, seq desc)` WHERE `is_private = false`: last-message preview recompute, incoming-since-cursor count and unread badge.
- Retention: until conversation deletion or erasure (Q-DB-12). Content is cleared, and the row kept, on erasure or unsend.

**`inbox_message_attachments`** (Class P). `message_id` composite FK `(workspace_id, message_id)` → `inbox_messages` CASCADE. `kind text not null` check (`image`, `video`, `audio`, `file`, `location`, `contact`, `sticker`, `story`, `share`, `unsupported`). `content_type text null` (per-channel allowlist, Q-DB-17). `file_name text null` ≤ 255, sanitised. `byte_size bigint null` check ≥ 0. `provider_media_id text null` (text). `storage_path text null`, `unique`; layout `{workspaceId}/{conversationId}/{messageId}/{attachmentId}.{ext}`. `copy_status text not null default 'pending'` check (`pending`, `copied`, `failed`, `expired`). `copy_attempts integer not null default 0`. `copy_next_attempt_at timestamptz not null default now()`. `copy_locked_until timestamptz null`. `version integer not null default 1`.

- Checks: `copy_status <> 'copied' or storage_path is not null`.
- Indexes: `(message_id)`; partial `(copy_next_attempt_at)` WHERE `copy_status = 'pending'` (copier queue).
- Outbound attachments are inserted as `copied`, from a consumed upload. No Meta media URL is stored; the copier re-reads the message to obtain a fresh one. Retention: follows the message.

**`inbox_conversation_reads`** (Class I). `member_id` composite FK → `workspace_members` NO ACTION. `conversation_id` composite FK → `inbox_conversations` CASCADE. `last_read_seq bigint not null` (**no default**; written at creation as a committed seq or the baseline cut, §2.4). `last_read_at timestamptz null` (display and audit). `forced_unread boolean not null default false`. Keys: `unique (workspace_id, member_id, conversation_id)`. Partial index `(workspace_id, member_id)` WHERE `forced_unread` (unread arm A). Retention: deleted with the conversation; kept when the member is removed.

**`conversation_timeline_events`** (Class P). `conversation_id` composite FK → CASCADE. `seq bigint not null` (same sequence as messages), `unique (conversation_id, seq)`. `event_type text not null` check (`order_draft_created` in P0; extended by migration with the registry in `@repo/contracts`). `subject_type text not null`. `subject_id uuid null` (no FK; the owner module validates). `summary jsonb not null default '{}'` (Zod per `event_type`; money in integer minor units; no message text). `source_key text not null`, `unique (workspace_id, source_key)` (writer idempotency). `actor_member_id` composite FK → `workspace_members` NO ACTION, nullable. `occurred_at timestamptz not null`. Retention: with the conversation.

### 1.5 Channel-side and workspace-side state

**`quick_replies`** (Class B). `shortcut text not null` check (lower case, `[a-z0-9_-]`, 1–40). `body text not null` check 1–4000. `created_by_member_id` composite FK → `workspace_members` NO ACTION. Keys: `unique (workspace_id, shortcut)`. Writes: owner or admin. Reads: every member. Hard delete.

**`inbox_webhook_events`** (Class P until `payload_redacted` is nulled, then I). `channel_id` composite FK → `inbox_channels` CASCADE. `source text not null` check (`whatsapp`, `instagram`). `event_type text not null` check (`inbound_message`, `echo_message`, `message_status`; full field set [SP-01]). `provider_event_ref text not null` (text). `idempotency_key text not null`, `unique (workspace_id, idempotency_key)`. The key is a SHA-256 over source, channel, provider event ref, event type and, for statuses, the status value. `payload_redacted jsonb null` (allowlist of fields; nulled at `done`). `status text not null default 'pending'` check (`pending`, `processing`, `done`, `failed`, `dead`). `attempts integer not null default 0` check ≥ 0. `next_attempt_at timestamptz not null default now()`. `locked_until timestamptz null`. `last_error_code text null` ≤ 64. `received_at timestamptz not null default now()`. `processed_at timestamptz null`.

- Checks: `status <> 'done' or processed_at is not null`; payload size ≤ 64 KB.
- Ingress: received at the unscoped `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram` routes. The signature check runs over the raw body (SP-09). The channel is resolved from the payload's `phone_number_id` or Instagram account id [SP-01].
- Granularity: one row per change item, not per POST. One failing item does not replay the others.
- Not stored: an unknown `phone_number_id` or Instagram account, or a bad signature. These are counted in `inbox.webhook.rejected{reason}` only.
- Indexes: partial `(next_attempt_at, id)` WHERE `status in ('pending','failed')` (drain claim with `SKIP LOCKED`); partial `(locked_until)` WHERE `status = 'processing'` (stale lease); partial `(processed_at)` WHERE `status = 'done'` (purge).
- Hold: a `message_status` whose `provider_message_id` is unknown becomes `failed` with backoff, then `dead` with a metric. It is never dropped. [proposal] backoff 30 s, 2 min, 10 min, 1 h, 6 h, then dead.

**`inbox_outbox`** (Class P until sent, then I). `conversation_id` composite FK → CASCADE. `inbox_message_id uuid not null`, composite FK `(workspace_id, inbox_message_id)` → `inbox_messages` NO ACTION, `unique (workspace_id, inbox_message_id)` (one send per message). `member_id` composite FK → `workspace_members` NO ACTION (sender identity; equals `sender_member_id`). `client_message_id uuid not null`, `unique (workspace_id, client_message_id)`. `kind text not null` check (`text`, `media`, `template`). `request_payload jsonb null` (text, template parameters, upload ids; nulled at `sent` or `abandoned`). `status text not null default 'pending'` check (`pending`, `sending`, `sent`, `failed`, `abandoned`). `attempts integer not null default 0`. `locked_until timestamptz null`. `last_error_code text null` (`SendFailureCode`). `provider_message_id text null`. `sent_at timestamptz null`. For Instagram multipart sends: `parts_accepted integer not null default 0`, `parts_total integer null` (planned provider calls; ≥ 2 for multipart, with `0 <= parts_accepted <= parts_total`), and `retry_blocked boolean not null default false` (a part is in flight/unconfirmed or at least one has been accepted).

- Checks: `status <> 'sent' or (provider_message_id is not null and request_payload is null)`.
- Indexes: partial `(created_at, id)` WHERE `status = 'pending'` (sender queue, `inbox.outbox.pending_age_s`); partial `(locked_until)` WHERE `status = 'sending'` (stale lease; moves to `abandoned`, never re-created).
- Retention: payload nulled at `sent` or `abandoned`. Retain the outbox replay state, message key and message hash together: expire sent sends 30 days after they became sent, abandoned sends 90 days after abandonment, and private notes 30 days after creation. Pending, sending and failed sends have no expiry; a successful explicit retry transition clears the old deadline until the next terminal outcome. Under the same message lock used by replay and retry, cleanup atomically deletes an expired outbox row and clears the message key, hash and deadline, preserving the timeline message and its terminal delivery projection (§2.7). For notes, clear just the replay fields. Run this cleanup in a job and apply it on demand before reusing a conflicting expired key; expired keys no longer reserve the client id.

**`inbox_connect_attempts`** (Class S; hash only). `member_id` composite FK → NO ACTION. `channel_type text not null` check. `reconnect_channel_id uuid null`, composite FK → `inbox_channels` NO ACTION. `ticket_hash text not null`, `unique`: the SHA-256 of a single-use WhatsApp Embedded Signup ticket [SP-04] or of the Instagram OAuth `state` [SP-03]. The plaintext is never stored. `return_target text not null` check (`web`, `native`). `status text not null default 'open'` check (`open`, `calling_provider`, `unknown`, `completed`, `failed`, `cancelled`, `expired`). `failure_reason text null` (safe code). `expires_at timestamptz not null`. `consumed_at timestamptz null`. `result_channel_id uuid null`, composite FK → NO ACTION. Consume is a single conditional update: `status = 'calling_provider', consumed_at = now() WHERE ticket_hash = $1 AND status = 'open' AND expires_at > now()`, which must affect one row. Partial index `(expires_at)` WHERE `status in ('open','calling_provider','unknown')` (cleanup). Retention: purged 7 days after `expires_at` [proposal, Q-DB-13]. Status read (`04` §5.9): `GET /workspaces/{workspaceId}/connect-attempts/:attemptId` returns the attempt only when the caller is a member of `workspaceId` (otherwise 404 `workspace_not_found`), `attempt.workspace_id = workspaceId`, and the caller is the member who started the attempt. Any other case, including an unknown attempt, returns 404 `not_found`, and the client shows its neutral invalid-link state.

**`inbox_attachment_uploads`** (Class P). `member_id` composite FK → NO ACTION. `kind text not null` (as `inbox_message_attachments.kind`). `declared_content_type text not null`. `declared_byte_size bigint not null` check > 0 (upper bound from `INBOX_ATTACHMENT_LIMITS` in Zod, Q-DB-17). `storage_path text not null`, `unique`; server-assigned. `status text not null default 'pending'` check (`pending`, `validated`, `rejected`, `consumed`). `consumed_message_id uuid null`, composite FK → NO ACTION. `expires_at timestamptz not null`. Partial index `(expires_at)` WHERE `status in ('pending','validated','rejected')` (cleanup). Retention: [proposal] pending, validated and rejected uploads and any staged or unused validated objects are removed 24 h after creation (Q-DB-13).

**`audit_events`** (Class P; no secrets). `workspace_id uuid null` with **no foreign key**, so audit survives teardown. Required for workspace actions; null for account-wide billing actions, whose target identifies the billing account or affected billing row. `actor_user_id uuid null`, `actor_member_id uuid null` (no foreign keys). `action text not null` check (`channel.connected`, `channel.disconnected`, `credential.revoked`, `workspace.created`, `workspace.settings_updated`, `member.invited`, `invitation.accepted`, `invitation.revoked`, `member.role_changed`, `member.removed`, `member.left`, `customer.erased`, `conversation.resynced`, `workspace.deletion_started`, `workspace.deleted`, `billing.subscription_assigned`, `billing.account_suspended`, `billing.account_reactivated`, `billing.override_set`, `billing.override_removed`). `target_type text not null`. `target_id text null`. `metadata jsonb not null default '{}'` (Zod allowlist; no PII, no tokens). `occurred_at timestamptz not null default now()`. Index `(workspace_id, occurred_at desc)`. Append-only is enforced by a `BEFORE UPDATE OR DELETE` trigger in a custom migration. FND-05 (M1, `09` PR-13) creates the table and a trigger that rejects every UPDATE and DELETE. DB-06 (`09` PR-41) then replaces the trigger function to permit the definer-only purge and adds the retention function. This table is an exception to API ownership: a dedicated migration role owns it; the API has INSERT and required SELECT only, with no ownership, DDL rights or membership in maintenance roles. A scheduler-only role may execute a fixed, parameterless retention function (revoke PUBLIC execution; pin the search path and qualify table names). The function runs as a dedicated NOLOGIN definer granted only the SELECT and DELETE needed for the purge. The trigger rejects all UPDATEs and permits DELETE only for that definer and only when `OLD.occurred_at < transaction_timestamp() - interval '1 year'`. The function uses the same fixed predicate. The API cannot execute it or assume either role. Ordinary workspace teardown never performs this purge (Q-DB-13).

**`inbox_erasure_requests`** (Class P, ids only). `kind text not null` check (`customer`, `workspace`). `customer_id` composite FK → `customers` NO ACTION, nullable. `status text not null` check (`requested`, `in_progress`, `completed`, `failed`). `steps jsonb not null default '{}'` (step → `completed_at`; Zod; no PII). `requested_by_member_id` composite FK → NO ACTION. `completed_at timestamptz null`. Partial unique `(workspace_id, customer_id)` WHERE `status in ('requested','in_progress')`. Retention: after completion the row keeps no PII.

## 2. Semantics (pseudocode level)

### 2.1 Write transaction (every writer of messages or timeline events)

```
tx:
  -- inbound only: lock the workspace/channel row before any identity or alias lookup
  refs := distinct present sender references (WhatsApp: from, user_id, parent_user_id; Instagram: IGSID)
  matches := distinct contact ids in this workspace/channel where identity_ref is in refs
             UNION contact ids via inbox_contact_aliases where alias_ref is in refs
  if matches has more than one contact: hold receipt; do not select a contact or write a message
  if matches has one contact:
    resolved := the only match
    if WhatsApp and from is present and from != resolved.identity_ref:
      set resolved.identity_review_pending = true and hold the receipt in the same transaction
      leave identity, phone and aliases unchanged; stop processing this receipt
    contact := resolved
  if matches is empty:
    if canonical sender reference is missing: hold receipt
    else: INSERT contact by canonical sender reference (WhatsApp: from; Instagram: IGSID)
  -- In the same locked transaction, check proposed references against both namespaces.
  -- For a resolved or newly inserted WhatsApp contact, insert missing user_id (bsuid)
  -- and parent_user_id (parent_bsuid) aliases for that contact. Skip existing aliases
  -- of that contact without changing their kind; for a new value in both fields, use bsuid.
  -- outbound, before conversation lock: look up/lock the existing workspace/client id, if present
  -- Authorize the conversation first. If an unexpired key exists, compare the message request hash:
  -- equal -> 200 with the original note or current send state; different -> 409 idempotency_conflict.
  -- This path bypasses new-send gates and never enqueues work. For an expired key, clear the
  -- replay state atomically, commit, and restart the write in a fresh transaction.
  -- Otherwise check the gates for a new write (01 F2).
  -- every writer
  INSERT conversation ... ON CONFLICT (workspace_id, channel_id, contact_id) DO NOTHING
  SELECT * FROM inbox_conversations WHERE workspace_id = $w AND id = $c FOR UPDATE      -- the lock
  -- inbound: duplicate check
  if a message with (workspace_id, channel_id, provider_message_id, provider_part_index) exists:
    if that row is imported (planned, post-launch; 01 F7): promote it (clear imported, keep its seq); the next two lines are skipped
    else: skip that row
  seq := nextval('inbox_item_seq')                                                       -- after the lock
  INSERT inbox_messages (seq, ...) ON CONFLICT DO NOTHING RETURNING id
  -- inbound: conflict = duplicate, skip that row
  -- outbound: if a concurrent insert won the client id, roll back and restart the replay check.
  -- Never create an outbox row for a private note.
  apply §2.3, §2.5 and §2.8 to the locked conversation row (the window is computed, not stored); UPDATE with version + 1 only if a stored value changed
  mark the receipt done (inbound) or write the outbox transition (provider sends only), in the same tx
commit
-- Phase 2 only: publisher.enqueue(changeSet), after commit, never inside the tx, never throws
```

- A WhatsApp contact-card receipt applies the message insert and projection to each entry in array order under the same conversation lock, then marks the receipt done once. The raw provider message id stays unchanged.
- Inbound lock order is channel → contact → conversation. Every identity or alias writer (including identity-change events) must take the same channel row lock before lookup or mutation, and check both namespaces before inserting or changing either. A collision holds the receipt; it never selects or merges either contact. Two concurrent first messages serialize on that lock and reuse the same contact and conversation. No network I/O inside the transaction. Media download and profile fetch run outside it.
- Outbound writes (`submit`, `retry`) and the mounted automatic read (`read`, `arrival`) authorize the actor before anything else, inside the write transaction, and take locks in this order: workspace row `FOR SHARE` → acting member row `FOR SHARE` → channel → idempotency key → message → conversation (a read takes workspace → member → conversation). The member must be active, in this workspace and bound to the session user (`userId`); the role is read from that row, and the permissions the request claimed can only narrow it. The acting user id is part of the idempotency hash. Any path that changes a workspace or its members (removal, rebinding, role change, deletion) must take the workspace row and then the member row before any channel or conversation lock, so it waits for an authorised write instead of deadlocking with it. `read` and `arrival` require the session actor and refuse without one (`forbidden`); the other commands (resolve, reopen, flag, unflag, unread) still call `member()` and are not yet bound this way until they are mounted from an automatic path.
- Inbox reads (counts, list, detail, timeline) revalidate the real session actor inside one read-only repeatable-read snapshot, before any row is read and in the same snapshot as the data: the session user, the active workspace and member (bound to that user), the member's current stored role and the claimed `inbox.read` intersected with it. Row locks are not allowed in a read-only transaction, so a read takes none: it sees the committed state at its snapshot and never waits for a membership change, and the next read sees that change. A removed, rebound or inactive-workspace actor is `workspace_not_found` (404), a role or claim without `inbox.read` is `forbidden` (403). The `/conversations` date-only filter converts dates from the workspace timezone before the snapshot opens; it returns nothing to the caller until the snapshot has authorised them.
- Receipts are claimed with `SKIP LOCKED`, so processing order across replicas may differ from arrival order. `seq` reflects processing commit order. Provider time is kept for display and the window. Needs Action follows processing order conservatively. A late customer message always counts as new work, even when its provider timestamp precedes an already processed echo. A late echo cannot clear a customer message with a newer provider timestamp.

### 2.2 Why `seq` is safe as a cursor

- Hazard: `nextval` is not transactional. Tx A takes 100 and has not committed. Tx B takes 101 and commits. A reader with `last_seen = 101` misses 100 when A commits. Any cursor that compares seq across rows, or over a global feed, has this gap.
- Safe approach: every writer takes `FOR UPDATE` on its conversation row before `nextval`, and holds it until commit. Consequences:
  1. Within one conversation, seq order equals commit order.
  2. If a committed message in conversation X has seq N, every message in X with seq < N is already committed. A reader that sees N has seen everything below it.
  3. The sequence is global, so values inside one conversation are increasing but not contiguous. Rolled-back transactions leave gaps. Never assume density.
- Scope rule: seq is compared only within one conversation (unread, Needs Action, read cursor, timeline). Lists paginate on `(sort_at, id)`. Realtime hints, when they exist, carry ids and versions, never seq.
- Alternative not chosen: a per-conversation counter column updated under the same lock. It is transactional and dense, but the global sequence is the chosen design (DB-6). The lock is required either way.

### 2.3 Inbound rules (inside §2.1, on the locked row)

- Promotion (planned, post-launch; `01` F7): a live receipt that matches an imported row applies this section once, with the row's existing seq and provider time. It uses `last_incoming_seq = greatest(last_incoming_seq, seq)` and `last_incoming_at = greatest(...)`, so an earlier import cannot move the cursor backward. Imports never apply this section. A repeated live receipt is a no-op.
- For every inserted public incoming message, set `last_incoming_seq = seq`. Use the provider timestamp as `t`; if it is missing or more than `received_at` plus the clock-skew tolerance, use `received_at` and record the fallback (Q-DB-11). Store `t` as the incoming row's `provider_created_at` and set `last_incoming_at = greatest(last_incoming_at, t)` (or `t` when unset).
- If `status in ('resolved','snoozed')`: `status = 'open'`, `snoozed_until = null`. The row moves from Resolved back to All, Unread and Needs Action. Add the optional timeline event "Reopened by customer message" (Q-DB-8).
- Inbound messages are never private. An unsend (`is_deleted`) of an incoming message does not change `last_incoming_*`, unread or the window; it only changes preview and content (§2.8).
- Preview and `sort_at` per §2.8, then recompute §2.5.

### 2.4 Unread (per member)

```
hasUnread(member, conv):
  read := reads[member, conv]
  if read exists:  return read.forced_unread OR conv.last_incoming_seq > read.last_read_seq        -- arm A
  else:            return conv.last_incoming_at IS NOT NULL
                          AND conv.last_incoming_at > greatest(member.joined_at, channel.connected_at)  -- arm B

unreadCount(member, conv):
  if read exists:  min(100, count(public incoming with seq > read.last_read_seq))
  else:            min(100, count(public incoming with provider_created_at > baseline)),  baseline = greatest(joined_at, connected_at)
  if forced_unread and count = 0: 1
```

- Markers, in order:
  - `markRead(source, throughMessageId?)`: `target = msg.seq` when `throughMessageId` is given (404 `message_not_found` if it is not in this conversation); otherwise `conv.last_incoming_seq`. Then `INSERT reads (last_read_seq = target, forced_unread = false) ON CONFLICT DO UPDATE SET last_read_seq = greatest(reads.last_read_seq, excluded.last_read_seq), last_read_at = now(), forced_unread = CASE WHEN source = 'arrival' THEN reads.forced_unread ELSE false END`.
  - `markUnread` on a conversation with no row: in the same transaction, under the conversation lock, find the minimum seq of a public incoming message with `provider_created_at > baseline`. Set `cut` to the greatest public incoming seq strictly below that minimum, or the greatest public incoming seq if there is no such minimum (default 0 if there is no candidate). Then `INSERT reads (last_read_seq = cut, forced_unread = true) ON CONFLICT (workspace_id, member_id, conversation_id) DO UPDATE SET forced_unread = true`. If markRead inserted first, this preserves its cursor. Every post-baseline message stays unread; a late pre-baseline arrival after the cut can also count as unread.
  - `markUnread` on a conversation with a row: `UPDATE reads SET forced_unread = true`; the cursor does not move.
- Invariant U1: a read row's cursor is always a committed seq. It is the baseline cut (0 when no message precedes the baseline) or a markRead target. A row is never created with a cursor that would hide post-baseline messages. Conversations with no read row are governed only by arm B.
- Invariant U1 corner: a late-arriving message whose provider time is before the baseline but whose seq is after the cut is counted as unread by the seq cursor. Accepted [I]; it is rare, and it errs toward showing unread.
- Invariant U2: the cursor only moves forward (`greatest`). Concurrent reads are idempotent.
- Arm B compares `last_incoming_at` (provider time) with local `joined_at` and `connected_at`. That mixes clocks. Skew is small [I]. It is the one timestamp comparison left, and it sits in the query, not in a stored cursor.
- Query shape: two disjoint arms. Arm A is reads joined to conversations, with `forced OR cursor behind`. Arm B is conversations with no read row for the member, with `last_incoming_at > baseline`. Each arm is LIMIT 100 for counts. The Unread tab merges both arms by `(sort_at, id)` keyset.

### 2.5 Needs Action

```
recompute(conv):   -- called inside every write tx, on the locked row
  auto   := conv.last_incoming_seq > greatest(conv.last_human_reply_seq, conv.needs_action_cleared_through_seq)
  active := conv.status in ('open','pending')
  conv.needs_action_auto   := auto
  conv.needs_action        := (auto OR conv.needs_action_manual) AND active
  conv.needs_action_reason := null if not needs_action; 'manual' if manual; else 'customer_waiting'
```

| Event (inside its tx)                              | Effect on stored fields                                                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Inbound public message                             | `last_incoming_seq = seq`; reopen if resolved or snoozed; recompute                                                                    |
| Seller send accepted by Meta (`pending` → `sent`)  | `last_human_reply_seq = max(…, msg.seq)`; if resolved, `status = 'open'` (Q-DB-5); recompute                                           |
| Send refused (`failed`) or ambiguous (`abandoned`) | No change. The customer is still waiting                                                                                               |
| Private note                                       | No change                                                                                                                              |
| Echo (`native_echo`) accepted                      | Advance `last_human_reply_seq` only if the echo is at least as recent as `last_incoming_at` or there is no incoming message. Recompute |
| Resolve (SellerDesk action)                        | `needs_action_cleared_through_seq = last_incoming_seq`; `needs_action_manual = false`; `status = 'resolved'`; recompute                |
| Reopen (SellerDesk action)                         | `status = 'open'`; recompute (no new inbound means auto stays false)                                                                   |
| `PUT needs-action {value: true}` on resolved       | 422 `validation_failed`, `fields.status`                                                                                               |
| `PUT needs-action {value}` otherwise               | `needs_action_manual = value`; recompute                                                                                               |

- A live receipt that promotes an imported row (planned, post-launch; `01` F7) has the effects of the inbound public message row above, applied once (§2.3).
- A reply's seq is the seq assigned when the send row was written (DB-7), so it is correct even when Meta accepts the send late. A customer message with a higher seq is still later than the reply, so it sets auto again (test 37).
- A reply with a lower seq than the incoming message does not answer it: `auto` stays true, because the formula compares seqs and the incoming message is later.
- No ties exist (strict seq).
- The manual flag is sticky across replies, reopen and snooze. Only resolve clears it.

### 2.6 Reply window

```
computeWindow(channelType, last_incoming_at, now):
  if last_incoming_at is null:                 expired, expiresAt = null
  raw_end   := last_incoming_at + 24 h                   -- WINDOW_HOURS; not yet confirmed against Meta [SP-02]
  effective := raw_end - INBOX_WINDOW_SAFETY_MARGIN_SECONDS        -- 300 s default
  if now >= effective:                         expired
  elif effective - now <= INBOX_WINDOW_CLOSING_SOON_SECONDS:  closing_soon     -- 7200 s default
  else:                                        open
```

- The basis is **provider** time, not ingest time. Provider time is earlier, which makes the window stricter. Lag and skew below the margin are safe.
- Send gate for provider-bound messages, before any outbox row (private notes bypass it): a disconnected channel returns 409 `channel_disconnected` first. Free-form returns 409 `window_expired` when the window is expired. WhatsApp offers approved templates only. Instagram sends are blocked with an explanation (Q-DB-9). A template must have status `APPROVED` (case-insensitive, stored uppercase) with an exact name and language, otherwise 422 `template_not_approved`. Parameters are checked against the components, otherwise 422 `template_params_invalid`.
- Apply the WhatsApp recipient gate in `03` W5 before creating or explicitly retrying an outbox send, and recheck before dispatching queued work. A held identity change blocks the send even if the stored phone is still valid. Set the contact hold under the existing channel lock. Clear it under the same lock only after verified resolution of the held changes; receipt cleanup and later non-conflicting messages do not clear it.
- A template send and an echo never move `last_incoming_at`.

### 2.7 Delivery status (outgoing seller messages only; echoes and private notes carry none)

```
apply(current, incoming):
  current = null or 'pending':       accept sent | delivered | read | failed
  incoming = 'failed':               accept only when current in ('pending','sent'); else no-op
  current = 'failed':                accept delivered | read (non-absorbing); ignore sent
  otherwise: rank sent=1 < delivered=2 < read=3; accept iff rank(incoming) > rank(current); equal is a no-op with no version bump
```

- The rule lives in the `UPDATE … WHERE` clause, so concurrent writers cannot regress a status.
- Retry is offered only for a send whose server result has `retryEligible = true` (see below).
- Instagram multipart: persist the part count before dispatch. Under the active attempt lease, commit `retry_blocked = true` before each provider call. After acceptance, increment `parts_accepted` and keep the block. A definitive refusal clears the block only if no part was accepted and no call is unconfirmed. Stop at the first failure or ambiguous outcome; only full acceptance marks the message sent. Lease expiry moves the outbox to `abandoned` without clearing counters or the block. A stale worker cannot clear the block or start another call.
- When the outbox moves to `abandoned`, set the message's `send_abandoned = true` in the same transaction. Clear it only when an explicit retry starts a new attempt or a confirmed provider status resolves the specific abandoned attempt. A status for an earlier attempt, or one that matches only the message or client id, must not clear the flag. G15 remains open on which attempt identifiers are available and how to store them; without verified attempt-level correlation, leave the flag set. Bump the message version when the flag changes. Expiry of replay data never clears this projection.
- Expose `retryEligible: boolean` and `partialDelivery: boolean` in `SendMessageResult` (including replay) and the timeline message. Partial delivery means at least one accepted part and fewer than planned; project it onto the message as parts are accepted, so it survives outbox cleanup. Bump the message version when either field changes with persisted delivery state. `retryEligible` is false for private notes, missing or expired outbox state, an active attempt, accepted or unconfirmed multipart sends, and completed sends. It is true only for an otherwise eligible failed or explicitly retryable abandoned send with the route, channel and window gates satisfied. Recheck under the attempt lock before retrying, even if the UI was offered Retry. Keep the existing duplicate warning for eligible abandoned sends; the original canonical payload must be supplied and match the saved hash if the abandoned row no longer holds the payload.
- The Instagram UI shows a single grey tick for `sent`, `delivered` and `read` until a verified read signal exists (Q-DB-10).

### 2.8 Preview, sort time and search text

- Preview: recompute from `(conversation_id, seq desc) WHERE NOT is_private` on insert of a public message and on deletion of the latest public message. Text: whitespace collapsed, trimmed, ≤ 120 characters stored (the UI adds the ellipsis). Media without a caption: Photo, Video, Document, Audio. Location, Contact, Unsupported message, Message deleted, Template (`Template: <name>` when no body is stored). Private notes and timeline events are never previews.
- `sort_at = greatest(sort_at, message time)` for public messages (outgoing counts at its local time). Private notes do not move it.
- `search_text` (≤ 600): NFKD, combining marks removed, lower case, whitespace collapsed, over contact `display_name`, contact `handle`, digits of `phone_e164`, linked `customers.display_name`, and `last_message_preview`. Refresh on: contact upsert or profile change (fan-out `(workspace_id, contact_id)`), customer rename or erasure (fan-out via contacts with `(workspace_id, customer_id)`), and preview change.

### 2.9 Tabs, counts, keyset and filters

- Predicates, chosen in code and not by a parameter branch (a partial index is not used under `OR $tab`):
  - All: true.
  - Resolved: `status = 'resolved'`.
  - Needs Action: `needs_action` (partial index).
  - Unread: §2.4 arms.
- Keyset: `(sort_at, id) < ($t, $id)`, opaque base64url cursor `{t, id}`. Default limit 30, max 100. Ties by `id desc`.
- Counts, one statement: `all` (index-only count on the sort index), `resolved`, `needsAction` (partial index count), `unread` (two arms, each capped at 100; shown as "99+"). Counts ignore filters and search.
- Known limit: `sort_at` moves up while a user pages. A conversation bumped above the cursor can be missed by a traversal in progress. The head refetch (on focus, on poll, and on hints in Phase 2) resets the list.
- Filters: `channelId` (P0), `from`/`to` on `sort_at` in workspace timezone (P0), `assigneeId`, `label`, `priority` (P1: 422 until built). Unknown filters are rejected, never ignored.

### 2.10 Search

1. Normalise input: NFKD, strip combining marks, lower case, trim, collapse spaces, strip one leading `@`.
2. If only digits and `+ - ( )` and spaces remain, match on digits.
3. Reject with 422 `validation_failed` (`fields.q`) when shorter than **3** or longer than 100 characters.
4. Escape `\`, `%`, `_`. Match with `ILIKE` through the ORM. No raw SQL in application code.
5. Composes with tab and filters by AND, ordered by `(sort_at, id)`. Private notes and older messages are not searched in P0.

### 2.11 Timeline (messages and events, one seq)

```sql
-- two indexed arms, one total order by seq
(SELECT 'message' AS item_kind, m.id, m.seq FROM inbox_messages m
   WHERE m.workspace_id = $w AND m.conversation_id = $c AND m.seq < $cursorSeq
   ORDER BY m.seq DESC LIMIT $n1)
UNION ALL
(SELECT 'event', e.id, e.seq FROM conversation_timeline_events e
   WHERE e.workspace_id = $w AND e.conversation_id = $c AND e.seq < $cursorSeq
   ORDER BY e.seq DESC LIMIT $n1)
ORDER BY seq DESC LIMIT $n1;          -- $n1 = limit + 1; cursor = { s: seq }
```

- Hydrate the selected message items from `inbox_messages`. Return the persisted `send_abandoned` flag as `sendAbandoned`; when true, display “Delivery unconfirmed” (the first attempt may have gone through) even if `delivery_status` remains `pending` and the outbox row has been purged after 90 days. The outbox may supply live retry eligibility, never the abandonment label. A missing or expired outbox means `retryEligible = false`. Preserve `partialDelivery` from the message projection.
- Activity rows do not exist. Private notes are staff-only items with a distinct style. Order draft cards are events.
- The thread head is refetched on focus or poll (and on hints in Phase 2). The refetch replaces the head page by id (dedupe map). A commit can never land below a loaded head (§2.2).

## 3. Realtime (Phase 2, API-hosted SSE)

P0 ships without push. The client refetches on focus, foreground and reconnect, and it polls (§3.5). Phase 2 adds an **API-hosted SSE stream** fed by Redis pub/sub. Supabase Realtime is not used (the project does not run on Supabase; Q-3). The event contract in §3.2 and the client rules in §3.5 are transport-independent, so screens never change when push is added.

### 3.1 Transport and identity

The stream authenticates with the same better-auth session as every other API route. The Expo client must be able to send that session on an SSE request; SP-07 confirms it (a native EventSource polyfill or a fetch stream, with the `Cookie` header). Replicas fan out through Redis pub/sub (ioredis is already a dependency). Pub/sub is fire-and-forget, so a hint published while no replica is subscribed is lost. That is acceptable because hints carry no content and the client refetches. Revocation: the server re-checks membership at most every 5 min on an open stream and closes the stream on removal [proposal, Q-DB-3].

### 3.2 Topic, events and payloads

- Topic `workspace:{workspaceId}:inbox`. One stream per session and active workspace, owned by the route adapter.
- Events (names fixed by this spec): `inbox.message.upserted {conversationId, messageId, version, conversationVersion}`; `inbox.conversation.upserted {conversationId, version}`; `inbox.conversation.read {conversationId, memberId, conversationVersion}`; `inbox.counts.changed {}`; `inbox.channel.status_changed {channelId, status, version}`; `inbox.timeline.upserted {conversationId}`.
- Payload rule: ids, versions and enum values only. No text, names, phone, handle, token or raw payload. Enforced by a schema test and a log scan.

### 3.3 Publisher (after commit; Phase 2)

- Producers return a ChangeSet of rows whose `version` changed. It is handed to `enqueue` after commit.
- Coalescing (code constants): conversation 250 ms per conversation, keeping the highest version; counts 1 s per workspace; flush 100 ms; queue 5000 with drop-oldest and a count; timeout 2 s; concurrency 2; one retry after 300 ms; circuit opens after 5 consecutive failures for 30 s.
- Transport: the publisher writes to Redis pub/sub; each API replica streams to its connected clients.
- Failure never changes a write outcome. A crash between commit and enqueue loses the hint. The next refetch or poll converges.

### 3.5 Client rules

**P0 (no push)**

- Refetch list page 1, counts and thread head on focus, foreground and reconnect. Poll every 20 s while the inbox is open [proposal, carried from the earlier fallback interval]. Back off from 1 s to 30 s with jitter after errors [proposal].
- `setQueryData` only for optimistic send and mark-read, with rollback.
- Keys `['inbox', …, workspaceId, …]`. Cleared on logout and on workspace switch.
- Send: `clientMessageId` is generated once per user send. A replay with the same unexpired id returns the original result (200), or 409 `idempotency_conflict` on a different hash. No automatic retry. "Delivery unconfirmed" comes from the server's `sendAbandoned` message projection.

**Phase 2 additions (push)**

- Guard: apply `inbox.conversation.upserted` only when `hint.version > cached.version`. Ignore `inbox.message.upserted` for the same message when its `version` ≤ cached.
- Read hints carry no version; they trigger a debounced refetch only.
- Safety refresh every 5 min while joined. Fallback polling 20 s after 10 s not joined. Backoff 1 s to 30 s with jitter, as in P0.

## 4. Test catalogue (one line each, Given / When / Then)

**Fixture F1** (used by test 56). Member M joined at J = Jan 10 09:00, 2026. Channels were connected before J. Times are provider times. "Last reply" is the latest seller send or echo.

| Conv | Channel · status | Last incoming | Last reply                      | M last read  | Manual                 | Forced | What matters                                                   |
| ---- | ---------------- | ------------- | ------------------------------- | ------------ | ---------------------- | ------ | -------------------------------------------------------------- |
| C01  | IG · open        | Jan 12 10:24  | Jan 12 10:26                    | Jan 12 10:25 | no                     | no     | read before the reply                                          |
| C02  | WA · open        | Jan 12 09:56  | none                            | Jan 11 18:00 | no                     | no     | read before the message; unanswered                            |
| C03  | IG · open        | Jan 12 09:21  | none                            | Jan 12 09:30 | no                     | no     | read after the message; a private note at 09:45 is not a reply |
| C04  | WA · open        | Jan 11 16:00  | Jan 11 16:30 (template)         | Jan 11 17:00 | no                     | no     | template reply clears it                                       |
| C05  | IG · open        | Jan 11 12:00  | none                            | Jan 11 13:00 | no                     | no     | read after the message; unanswered                             |
| C06  | WA · resolved    | Jan 11 11:00  | none (resolved Jan 11 11:30)    | Jan 10 12:00 | no                     | no     | read before the message                                        |
| C07  | IG · snoozed     | Jan 12 08:00  | none                            | Jan 9 10:00  | no                     | no     | snoozed after the message                                      |
| C08  | WA · pending     | Jan 12 15:00  | none                            | Jan 12 15:05 | no                     | no     | pending, read, unanswered                                      |
| C09  | IG · open        | Jan 8 10:00   | Jan 8 10:05                     | Jan 11 10:00 | no                     | yes    | forced unread; nothing new since the read                      |
| C10  | WA · open        | Jan 8 09:00   | none                            | none         | no                     | no     | message before J; no read row                                  |
| C11  | WA · open        | none          | Jan 12 18:00 (seller-initiated) | none         | no                     | no     | no incoming message                                            |
| C12  | IG · open        | Jan 12 12:00  | Jan 12 12:30                    | Jan 12 12:30 | yes (set Jan 12 12:40) | no     | flag set after the reply; sticky                               |

Expected for M: All 12, ordered by `sort_at` as C11, C08, C12, C01, C02, C03, C07, C04, C05, C06, C09, C10 (C03 sorts at its 09:21 message, because the private note does not move `sort_at`). Unread 4: C02, C06, C07, C09. Needs Action 6: C08, C12, C02, C03, C05, C10. Resolved 1: C06.

**Ordering and concurrency**

1. Given two concurrent inbound messages in one conversation, when both commit, then seq order equals commit order and no reader sees the higher seq without the lower.
2. Given a writer holding the conversation lock, when a second writer inserts, then the second waits and commits after the first.
3. Given a transaction that took seq 100 and rolled back, when the next message inserts, then it gets a higher seq and no dedupe key remains.
4. Given a duplicate inbound webhook, when processed twice, then one message row, no reopen, no version bump.
5. Given two first messages from a new contact in parallel, when processed, then exactly one contact and one conversation exist.
6. Given the same phone number on two channels, when first messages arrive, then two conversations exist (one per channel).
7. Given a message and a timeline event written in one conversation, when the timeline is read, then both are ordered by seq with no duplicate or gap in a page.
8. Given a contact from channel A, when a conversation on channel B references it, then the database rejects the row (composite FK).

**Status and reopen**

9. Given an open conversation with Needs Action, when the seller resolves, then status resolved, `cleared_through = last_incoming_seq`, manual false.
10. Given a resolved conversation, when the seller resolves again, then 200 with the same state, no outbox row, no event.
11. Given a resolved conversation, when the customer writes, then same conversation id, status open, `last_incoming_seq` = new seq, `needs_action_auto` true.
12. Given a snoozed conversation, when the customer writes, then status open and `snoozed_until` null.
13. Given a resolved conversation with no new inbound, when the seller reopens, then Needs Action stays false.
14. Given a resolved conversation, when a seller reply is accepted, then status open and Needs Action false (default; Q-DB-5).
15. Given a resolved conversation, when `PUT needs-action {value: true}`, then 422 `validation_failed`, `fields.status`.

**Messages and delivery**

16. Given a WhatsApp image with a caption, when mapped, then kind media and preview is the caption; without a caption, preview is "Photo".
17. Given an unknown WhatsApp message type, when mapped, then an `unsupported` placeholder is stored and the receipt is done (no throw).
18. Given a webhook batch with three changes, when drained, then all three are processed with one receipt each.
19. Given status `delivered` then `read` on Instagram, when applied, then one grey tick at each stage.
20. Given status `failed` after `delivered`, when applied, then it is ignored and status stays `delivered`.
21. Given status `failed` after `read`, when applied, then it is ignored.
22. Given status `failed` after `sent`, when applied, then status failed with the safe code, and Retry is offered.
23. Given `failed` then `delivered`, when applied, then status delivered (non-absorbing).
24. Given `read` then a late `sent`, when applied, then status stays `read`; an equal status writes no version.
25. Given a status for an unknown `provider_message_id`, when drained, then the receipt is held with backoff and goes `dead` with a metric after the last attempt, never dropped.
26. Given an unsend (`is_deleted`) of the latest public message, when applied, then the placeholder is shown, the preview becomes "Message deleted", seq and timestamps are unchanged, and unread is unchanged.
27. Given a native echo, when mapped, then origin `native_echo`, no delivery status, and it counts as a reply.
28. Given a private note, when inserted, then it is absent from preview, `sort_at`, unread, Needs Action, search and every provider call.

**Outbound send**

29. Given the WhatsApp window expired, when a free-form send is posted, then 409 `window_expired`, no message row, no outbox row, no provider call.
30. Given an open window, when a send is posted, then message `pending` and outbox `pending` are written in one transaction and 202 is returned.
31. Given a provider 5xx, when the send call fails, then outbox stays `sending`, there is no second provider call, no `failed` status, and it becomes `abandoned` at lease expiry.
32. Given a provider 4xx refusal, when recorded, then message `failed` with a safe code and outbox `failed` with payload retained.
33. Given the same `clientMessageId` and hash, when replayed, then the original note or current provider-send result is returned without creating an outbox row or calling the provider again. After the replay deadline, the old key and replay state are removed together before reuse.
34. Given the same `clientMessageId` with a different hash, when posted, then 409 `idempotency_conflict`.
35. Given a `failed` send, when the user retries, then the same message row is reused, the window is re-checked, and exactly one provider call is made.
36. Given an `abandoned` send, when the loop runs, then nothing is resent automatically and the UI shows "Delivery unconfirmed". After the 90-day cleanup deletes the outbox row, a fresh timeline read still returns `sendAbandoned = true` and `retryEligible = false`.
37. Given a customer message that arrives while a seller send is pending, when the send is accepted, then Needs Action stays true.
38. Given an unapproved template, when sent, then 422 `template_not_approved` and no rows.
39. Given a disconnected channel with an expired window, a provider send returns 409 `channel_disconnected` (checked first); a private note is stored locally without an outbox row or provider call.

**Unread**

40. Given member joined at J and a customer message before J with no read row, when computed, then hasUnread false and count 0.
41. Given a customer message after J with no read row, when computed, then hasUnread true and count 1; with one backlog message before J also present, the count is still 1.
42. Given `last_read_seq = last_incoming_seq`, when computed, then hasUnread false (strict >).
43. Given mark-read with `throughMessageId` m, when posted, then cursor = m.seq and messages after m stay unread.
44. Given a forced unread and mark-read with source `arrival`, when posted, then the forced flag stays true.
45. Given mark-unread on a conversation with no read row and no newer message, when posted, then hasUnread true and count 1; given three unread messages after the baseline instead, when posted, then the count stays 3 when the backlog precedes them in seq order. If a pre-baseline arrival has a higher seq than a post-baseline message, the cut stays below the post-baseline message so it remains unread.
46. Given two concurrent mark-read calls with different targets, the cursor is the higher target. If markRead inserts after markUnread saw no row, the markUnread upsert sets only the forced flag and preserves the winning cursor.
47. Given 150 incoming messages after the cursor, when the badge is computed, then count 100, displayed "99+".
48. Given a member who joins after a conversation's backlog, when the Unread tab is listed, then the backlog is not in it.

**Needs Action**

49. Given a customer message then a seller text reply, when recomputed, then `needs_action_auto` false.
50. Given a customer message then a native echo, when recomputed, then `needs_action_auto` false.
51. Given a customer message then a seller template, when recomputed, then `needs_action_auto` false (Q-DB-6).
52. Given a customer message then a private note only, when recomputed, then `needs_action_auto` true.
53. Given a customer message, a seller reply, then another customer message, when recomputed, then `needs_action_auto` true.
54. Given a manual flag set, when the seller replies later, then the conversation is still in Needs Action with reason `manual`.
55. Given a snoozed conversation with a waiting customer, when the Needs Action count is read, then it is excluded.

**Tabs, counts and search**

56. Given fixture F1, when counts are read for member M, then all 12, unread 4, needsAction 6, resolved 1.
57. Given two conversations with equal `sort_at`, when listed, then the higher id comes first, and two pages neither duplicate nor skip.
58. Given a conversation bumped during paging, when the head is refetched, then the list merges by id with no duplicate row.
59. Given a search query applied, when counts are read, then counts equal the unfiltered values.
60. Given stored "Priyá Sharmá", when `q = "priya"` is searched, then it matches (marks folded at write and at query).
61. Given `q = "a"` or `q = "%"`, when submitted, then 422 `validation_failed` on `fields.q`; a `%` in a name matches only literally.
62. Given phone digits 919876543210, when `q = "+91 98765"` is searched, then it matches.
63. Given "refund" appears only in a private note, when searched, then no match.

**Customers and linking**

64. Given two identities named "Priya", when ingested, then no automatic link.
65. Given a WhatsApp contact whose phone equals a customer's phone, when ingested, then a suggestion only and `customer_id` null.
66. Given a contact and a seller-entered customer, when linked, then `customer_link_method = explicit`, `linked_by` and `linked_at` set, and `search_text` refreshed.
67. Given a contact already linked to customer A, when linked to B, then 422 `validation_failed`.
68. Given a profile refresh with a different provider name, when applied, then the seller's customer name is unchanged.
69. Given an Instagram profile fetch failure, when processed, then the message is stored with a placeholder name and a retry is scheduled.
70. Given an erasure request, when completed, then the contact is unlinked, mirrors and `search_text` are cleared, notes and tags are deleted, the conversation is kept, and an audit event is written.

**Tenancy, auth, realtime and logging**

71. Given a conversation id from another workspace, when requested, then 404 `conversation_not_found`.
72. Given a non-member, when any inbox route is called, then 404 `workspace_not_found`; given an agent calling an owner-only route, then 403 `forbidden`.
73. Given a removed member, when the next API request is made, then 404 `workspace_not_found`.
74. [Phase 2] Given the SSE stream, when a non-member, a removed member, a member of workspace B or a malformed workspace id connects to `workspace:A:inbox`, then the connection is refused (404) and a member of A is accepted.
75. [Phase 2] Given a publish failure, when the publisher errors, then the write commits and the row is correct.
76. [Phase 2] Given a rolled-back transaction, when the publisher runs, then no hint is sent for it.
77. [Phase 2] Given replayed, duplicated and permuted hints, when applied, then the client cache equals a fresh refetch.
78. [Phase 2] Given a removed member with an open stream, when the Q-DB-3 re-check runs (at most every 5 min), then the stream is closed.
79. [Phase 2] Given a hint payload, when serialised, then only the §3.2 keys appear; no content, phone, handle or token.
80. Given a connect ticket, when `complete` runs twice, then the second call returns 409 `connect_attempt_invalid` (SP-04).
81. Given a webhook with a bad signature or an unknown channel, when received, then it is rejected, counted by reason, and no receipt row is written (SP-01, SP-09).
82. Given a log line from the mapper, drain or reconciler, when scanned, then it has no content, contact field, token, `*_enc` or raw payload.
83. Given a real Postgres in CI, when all migrations run from an empty database to head, then they apply without error and the schema matches the Drizzle snapshot (SP-05).
84. Given `audit_events`, direct UPDATE/DELETE and retention function execution as the API role are refused. The scheduled function removes rows older than one year and leaves recent rows untouched; the trigger refuses UPDATE and direct DELETE outside the definer role.

## 5. Decisions that supersede earlier drafts

Earlier planning drafts disagreed on the points below. Each bullet gives the choice this spec makes.

1. **Identity.** Earlier drafts assumed Supabase Auth JWTs and a Supabase Auth user id on `workspace_members`. This spec uses the better-auth session and a uuid foreign key to `users.id` (DB-1). The API does not verify Supabase JWTs.
2. **Hosting.** Earlier drafts assumed Supabase hosts Postgres, Storage and Realtime. This spec treats Postgres as the system of record, uses S3-compatible storage (Cloudflare R2) behind `AttachmentStorage`, and has no Supabase dependency (DB-2).
3. **Realtime in P0.** Earlier drafts shipped push in P0. This spec ships refetch on focus and polling. Push is Phase 2 over API-hosted SSE (§3).
4. **Revocation bound.** The stream re-checks membership at most every 5 min [proposal] and closes on removal.
5. **Realtime policy.** Earlier drafts had `realtime.messages` policies. They are dropped because Supabase is not used; no client policy exists anywhere.
6. **Cursor and ties.** Earlier drafts compared provider ids or timestamps across rows, and treated equal times as "answered". This spec uses `seq` under the conversation lock, and no ties exist (§2.2, §2.5).
7. **Delivery status.** Earlier drafts had no pre-send state and let `failed` overwrite `read`. This spec adds `pending`. `failed` applies only from `pending` or `sent`, and `delivered` and `read` never regress (§2.7).
8. **Unread baseline.** Earlier drafts used `joined_at` alone. This spec uses the later of `joined_at` and the channel's `connected_at` (§2.4).
9. **Window basis.** Earlier drafts used ingest time. This spec uses provider time less a 300 s safety margin (§2.6).
10. **Search.** Earlier drafts disagreed on the minimum length (2 or 3) and on the normalisation (NFKC or NFKD). This spec uses 3 to 100 characters and NFKD with combining marks removed, on write and on query (§2.10).
11. **Preview length.** Earlier drafts allowed 120, 140 and 280 characters. This spec stores at most 120 (§2.8).
12. **Customer link and mirrors.** Earlier drafts kept a `customer_channel_identities` table and mirrored contact fields onto conversations. This spec puts the link on the contact and joins by key (DB-9, DB-10).
13. **Needs Action marker and sort column.** Earlier drafts used a `last_resolved_at` timestamp or a provider ref as the resolve marker. This spec uses `needs_action_cleared_through_seq`, and `sort_at` is the only sort column.
14. **Enums.** Earlier drafts had origins `automation` and `system`, an activity message kind, a `sender_kind` column, and claimed the repo has no `pgEnum`. Those are dropped. The repo does define `user_role` as a `pgEnum`, which is unchanged (DB-5).
15. **Outbound write point.** Earlier drafts recorded a send only after the provider accepted it. This spec writes a `pending` message row at request time (DB-7).
16. **Duplicate sends.** Earlier drafts returned `duplicate_client_message`. This spec replays the original result with 200, and returns 409 `idempotency_conflict` for a different request hash (§3.5, test 34).
17. **Provider ids.** Earlier drafts used bigint provider refs. Meta ids are strings (`wamid`, Instagram `mid`), so they are `text`.
18. **Webhook receipts.** Earlier drafts keyed receipts by provider account and used Chatwoot-style dedupe keys. This spec keys them by `channel_id`, with one row per change and a SHA-256 key. Unknown channels and bad signatures are counted, not stored (§1.5).
19. **Audit and erasure.** Earlier drafts relied on grants for append-only audit, and planned a provider-side contact delete on erasure. This spec uses a trigger on `audit_events` (§1.5). Erasure unlinks locally, clears content and writes an audit event (test 70).
20. **Graph-call budget.** Earlier drafts kept a budget table. This spec uses the existing Redis rate limiter, and the budget fails closed on a store error. It must not reuse the auth limiter's fail-open bypass (§0, §6, Q-DB-18).

## 6. Verification gates and residual risks

- **SP-01 Meta webhook and signature capture [blocks §1.5 receipts; tests 18, 25, 81].** Signature header and HMAC scheme; whether one POST batches several entries; the status payload fields; the full `event_type` set; BSUID rollout and the `alias_ref` shape.
- **SP-02 WhatsApp send, templates and media [blocks §2.6, §2.7, §1.2, tests 29–39].** 24 h window length and exceptions; the template status set; the `biz_opaque_callback_data` echo on status webhooks (the only possible correlation key for ambiguous sends, R-AMBIG); WhatsApp `token_expires_at`; media download, content types and size limits; Graph API rate limits and their response headers, which set the Q-DB-18 cap.
- **SP-03 Instagram OAuth, tokens, send and media URLs [blocks §1.2, §2.6, §2.7, Q-DB-9, Q-DB-10].** Long-lived token lifetime and refresh; the OAuth `state` and the callback at `/integrations/meta/instagram/callback`; media URL behaviour, content types and size limits; whether a verified read signal exists; the profile fetch; the Instagram send rule.
- **SP-04 Embedded Signup, web and native [blocks `inbox_connect_attempts`; test 80].** The single-use ticket flow for connecting WhatsApp, on web and in the native app.
- **SP-05 DB role, RLS ownership and real Postgres in CI [blocks DB-4; tests 83, 84].** Determine whether the role the API connects as is the table owner or has `BYPASSRLS`, and test the first migration as a non-owner role. Real-Postgres CI uses a plain Postgres service container (no Supabase schemas are needed).
- **SP-06 Query performance at scale [blocks §1.4 indexes and §2.9].** `EXPLAIN (ANALYZE, BUFFERS)` at 50k conversations for: the All and Needs Action pages; unread arm B with 10k unopened conversations; `btree_gin` on `(workspace_id, search_text)`; counts p95 ≤ 100 ms [goal]. Contention: messages per conversation per second under burst, given the per-conversation lock.
- **SP-07 Realtime transport [blocks §3; Phase 2 only].** Confirm an SSE (or fetch-stream) request from the Expo client can carry the better-auth `Cookie`, survives AppState changes, and fans out across replicas through Redis pub/sub.
- **SP-09 Hono raw-body signature check [blocks test 81].** Confirm that Hono 4.13.23 exposes the raw body the signature check needs, before any JSON parsing.

**Residual risks**

- **R-SEQ.** Writers serialise per conversation. A single conversation's burst is bounded by one lock. Acceptable at launch scale [I].
- **R-AMBIG.** Timeouts with no correlation key (Instagram; WhatsApp without the callback echo, SP-02) leave the outcome "Delivery unconfirmed". The user decides whether to resend, which can duplicate. Owner: product. Mitigation: explicit copy and the single-retry rule.
- **R-RT-1 (Phase 2).** A removed member keeps hint delivery for at most the membership re-check interval (proposal 5 min, Q-DB-3). Content stays API-only.
- **R-TENANT.** If the API role bypasses RLS (expected, SP-05), a missing `workspace_id` predicate is a cross-tenant read. Mitigation: repository signatures take `workspaceId` first, plus cross-tenant tests (test 71).

**Riskiest design points:** (1) Native SSE session transport for realtime (SP-07; Phase 2 only). (2) The per-conversation lock must be taken before `nextval` in every writer (test 2). (3) Ambiguous send outcomes without a correlation key (R-AMBIG). (4) Unread arm B compares provider time with local join time, and `sort_at` paging is not snapshot-stable (§2.9). (5) RLS is not enforced for the API role; the repository predicate carries the isolation.

## 7. Open questions

Each question below is undecided. The proposed default is what this file uses until the question is closed. Facts marked [verify] or [SP-xx] are checked by the gates in §6 and are not repeated here.

- **Q-DB-1 Postgres host and Storage provider. [Answered]** Postgres: Supabase for now. Storage: S3-compatible (Cloudflare R2 today; any S3 bucket through environment variables), behind `AttachmentStorage`. SP-05 checks the role the API connects as and the pooler mode.
- **Q-DB-2 Realtime transport. [Answered by Q-3]** API-hosted SSE with Redis pub/sub. Phase 2 only; P0 has no push.
- **Q-DB-3 Revocation on the SSE stream.** Default [proposal]: the server re-checks membership at most every 5 min on an open stream and closes the stream on removal. No design exists yet.
- **Q-DB-4 Inbox session guard. [Answered by D-65]** `requireAuth` copies the admin behaviour (`disableCookieCache`, `disableRefresh`) but does not require `emailVerified`, because social sign-in can return an unverified email. Platform-admin routes keep `emailVerified` (`apps/api/src/modules/auth/admin/utils.ts`).
- **Q-DB-5 Seller reply on a resolved thread.** Default: the reply reopens the conversation to `open`, and Needs Action stays false (DB-8, §2.5).
- **Q-DB-6 Seller template send and Needs Action.** Default: a template send clears Needs Action, because it counts as a reply (test 51).
- **Q-DB-7 Who sets `pending` and `snoozed`, and whether a snooze ends at `snoozed_until`.** Default: a seller sets both; a scheduled job reopens the conversation when `snoozed_until` passes.
- **Q-DB-8 "Reopened by customer message" timeline event in P0.** Default: write it (§2.3).
- **Q-DB-9 Instagram sends in P0.** Default: keep the block with an explanation (§2.6) until SP-03 confirms the send rule.
- **Q-DB-10 Instagram read indication.** Default: a single grey tick for `sent`, `delivered` and `read` (§2.7), until a verified read signal exists (SP-03).
- **Q-DB-11 Clock-skew tolerance for provider timestamps.** Default [proposal]: 300 s, the same as the window safety margin (§2.3).
- **Q-DB-12 Time-based message retention.** Default: none. Messages live until conversation deletion, teardown or erasure (§1.4).
- **Q-DB-13 Retention periods marked [proposal].** Default: connect attempts are purged 7 days after `expires_at`; unconsumed uploads and their objects after 24 h; outbox `sent` rows 30 days, `abandoned` 90 days, `failed` until the user acts; `audit_events` 1 year.
- **Q-DB-14 Customer email uniqueness.** Default: not unique in P0; stored lower case; no unique index. Only phone is unique per workspace (§1.3).
- **Q-DB-15 Deleting a user account that holds memberships.** Default: block deletion while any membership is active. Use the normal removal or ownership transfer flow first, preserving the last-owner check under the workspace lock. In the account deletion transaction, serialize against membership creation and reactivation by locking the user row (those writes take the same lock before the workspace lock). Recheck for active memberships, then clear `user_id` and replace `display_name` with `Former member` on each retained membership before deleting the user. Keep membership ids, roles, timestamps and dependent rows. The FK remains `ON DELETE RESTRICT` as a guard against bypassing detachment. Any billing-account ownership reference still has to be resolved separately (`07` §4).
- **Q-DB-16 Workspace teardown.** Default: set `status = 'deleting'`, delete children in foreign-key order (messages and conversations, then contacts, then channels), keep `audit_events` (no foreign key), and write `workspace.deleted`.
- **Q-DB-17 Attachment limits and allowlists.** Default: size and content-type allowlists taken from the SP-02 and SP-03 provider documentation. `copy_status` becomes `expired` once the copier exhausts a retry budget (the budget is still to be set).
- **Q-DB-18 Graph-call budget values.** Default: a fixed window per workspace per channel in the Redis limiter, with a cap below the Meta limit documented under SP-02. A store error denies the call (fail closed).
- **Q-DB-19 Workspace timezone.** Default: the stored value defaults to `Asia/Kolkata`. Decided 2026-12-05 (D-61): the timezone is not a visible field on the create-workspace screen. The client sends it silently, prefilled from the device; the server default is `Asia/Kolkata`. The timezone and the business details columns are both on the same `workspaces` row (§1.1); there is no separate table.
- **Q-DB-20 Platform admin access to workspaces. [Answered]** None. `users.role = admin` makes manual plan assignments and suspensions only (`07` §6.2, DEFERRED). Support that needs to see a customer's screen is done by a video call with the user; no support-session feature is built.
