# 07 — Plans and entitlements (Base, Pro, …)

> Status: PLAN. Specification only. Nothing is built. Plan values (numbers per plan) are **configuration**, not code and not decided here: they live in one typed config file (§4a) that the product owner edits (`06` Q-35). This file defines the mechanism so any plan can have any numbers, periods and trial length.
> Origin: user answer to Q-34 — different subscription plans (Base, Pro, …) must differ in number of workspaces, connectable providers, products, orders and similar limits.

## 1. Goals and non-goals

**Goals**
- One mechanism for every limit and feature switch: workspaces, members, channels per workspace, which providers (WhatsApp, Instagram), products, orders, inbox on/off, and any later key.
- The server is the only authority. The app reads the effective entitlements to hide, disable or explain; it never decides.
- A plan can be added or changed by editing one config file and running a sync script, with no change to the enforcement points (data, not branches like `if plan === 'pro'`).
- Enforcement is race-safe (two parallel creates cannot both pass the last slot).
- Billing is pluggable: P0 assigns plans by a platform admin; Razorpay (INR; AGENTS.md says "future work") plugs in later without a schema change.

**Non-goals (P0)**: payment collection, invoices for the subscription itself, proration, coupons, usage-based billing, per-message quotas, self-serve plan change. The `products` and `orders` modules do not exist yet: this file defines their keys and the enforcement helper; those modules call it when they are built.

## 2. Decisions

| ID | Decision | Why |
|---|---|---|
| EN-1 | The plan is held by a **billing account**, not by a workspace. `billing_accounts` is owned by one user. Every workspace has a `billing_account_id`. A user's workspace count is limited by their account's plan. | A workspace limit cannot live on a workspace. |
| EN-2 | A user has **one billing account** (unique on owner). It is created in the same transaction as the user's first workspace, or on first plan read. | Simplest holder; matches "a user chooses a plan". |
| EN-3 | A plan is an **immutable versioned row** (`plans`: `code` + `version`). Changing numbers creates a new version. Subscriptions point at a specific version. | Existing customers keep what they bought until moved. |
| EN-11 | The **plan catalogue has one writer: the config file** `plans.config.ts` (§4a). A sync script writes a new version only when the values differ. There are no admin routes that create or edit plans, so the file and the database cannot drift. | One source of truth, reviewed in pull requests. |
| EN-12 | **Count-based keys are either a current count or a created-in-period count.** Workspaces, members, channels, quick replies and products are current counts (no period). Orders are created-in-period; the plan config sets the period (`day`, `week`, `month`, `year`, `lifetime`) and the anchor (§3). | User answer to Q-36: monthly, yearly or lifetime must be configurable. |
| EN-13 | **Trials are per plan** (`trial_days` in the config). A trial ends through `trial_ends_at`; when it passes, the account falls back to the default (free) plan automatically at read time. Whether a new account starts on a trial is a config switch (§4a). | User answer to Q-38: easily configurable. |
| EN-4 | Entitlement keys are a **typed registry in code** (`@repo/contracts`); values live in the database (`plan_entitlements`). A key missing from a plan means **not entitled** (limit 0, flag off). | Fail closed; typos cannot grant anything. |
| EN-5 | Effective value = **override** (if present and not expired) else **plan version** of the account's current subscription. Overrides are for custom deals and support fixes. | Normal SaaS pattern. |
| EN-6 | Limits are checked **at the moment of creation**, inside the creating transaction, after locking the counted parent row (§5). | Prevents parallel overshoot. |
| EN-7 | **Downgrade never deletes or disables existing data.** Over-limit existing items keep working; only new creation is blocked, and the app shows an "over limit" banner. | Safe and reversible. |
| EN-8 | Plans are assigned by a **platform admin** in P0 (existing `users.role = admin`, existing `admin` route). Self-serve upgrade and Razorpay come later. | No payment provider yet. |
| EN-9 | New accounts start on the **free default plan** (config `signup.initialPlan`, expected `base`) with a system-created active subscription and no payment. When a subscription ends, expires or is cancelled, the account falls back to this plan (answer to Q-37). | A new user must be able to create a first workspace. |
| EN-10 | The operator kill switch `INBOX_ENABLED_WORKSPACES` stays for rollout. The plan flag `inbox.enabled` is separate: both must allow. | Rollout safety is not a commercial rule. |

## 3. Entitlement registry (code)

Each key has a type (`limit` or `flag`), a scope (what is counted) and, for limits, a counting mode: `current` (rows that exist now) or `created` (rows created inside a period).

| Key | Type | Scope | Counted / effect |
|---|---|---|---|
| `workspaces.max` | limit | billing account | Workspaces with `status = active` linked to the account |
| `members.max` | limit | workspace | Active members plus pending invitations (§5.3) |
| `channels.max` | limit | workspace | `inbox_channels` not `disconnected` |
| `channel.whatsapp` | flag | workspace | May connect WhatsApp |
| `channel.instagram` | flag | workspace | May connect Instagram |
| `inbox.enabled` | flag | workspace | Inbox routes allowed |
| `quickReplies.max` | limit | workspace | Quick replies |
| `products.max` | limit | workspace | Products (module not built; key reserved) |
| `orders.max` | limit, `created` | workspace | Orders created in the plan's period (`month`, `year`, `lifetime`, …; module not built, key reserved). The period and anchor are part of the plan's entitlement row |

Adding a key = add it to the registry and to the plans that include it. Limit semantics: `limit_value = null` means **unlimited**; `0` means none. Flags use `enabled`.

**Periods (for `created` keys only).** `period` is one of `day`, `week`, `month`, `year`, `lifetime`. `anchor` is `calendar` (boundaries in the workspace timezone; the default) or `subscription` (boundaries counted from the subscription's `current_period_start`). `lifetime` has no anchor. Current-count keys must have no period (rejected by Zod at config load). A `created` key counts rows by `created_at` **including cancelled or archived rows**, so the owning module must soft-delete or cancel and never hard-delete, otherwise deleting would free quota.

## 4. Tables

Conventions as `02` §1 (uuid ids, timestamps, RLS enabled with no client policy). Plans are global (no `workspace_id`); accounts and subscriptions are keyed by `billing_account_id`.

**`billing_accounts`** (Class B). `owner_user_id uuid not null` FK → `users(id)` ON DELETE RESTRICT, `unique`. `status text not null default 'active'` check (`active`, `suspended`). Suspended accounts cannot perform member writes (creation limits read 0) but retain access to permitted reads.

**`plans`** (Class I). `code text not null` (`base`, `pro`, …; lower-case slug, check). `version integer not null` check ≥ 1. `name text not null` check 1–60. `status text not null default 'active'` check (`active`, `retired`). A retired version cannot be assigned to new subscriptions. `trial_days integer null` check ≥ 1 (null = no trial). `is_default boolean not null default false` (exactly one active default; enforced by a partial unique index on `(is_default)` WHERE `is_default`; set by the sync script from `signup.initialPlan`). `sort_order integer not null default 0`. Keys: `unique (code, version)`. Retention: never deleted.

**`plan_entitlements`** (Class I). `plan_id uuid not null` FK → `plans` CASCADE. `key text not null` (validated against the registry in Zod at write; no database enum, per DB-5). `limit_value integer null` check ≥ 0 (limit keys: null = unlimited). `enabled boolean not null default true` (flag keys; a limit key with `enabled = false` is treated as limit 0). `period text null` check (`day`,`week`,`month`,`year`,`lifetime`) and `anchor text null` check (`calendar`,`subscription`): used only by `created` keys (see §3). Keys: `unique (plan_id, key)`.

**`subscriptions`** (Class B). `billing_account_id uuid not null` FK → `billing_accounts` NO ACTION. `plan_id uuid not null` FK → `plans` NO ACTION. `status text not null` check (`trialing`, `active`, `past_due`, `canceled`, `expired`). `source text not null default 'admin'` check (`system`, `admin`, `razorpay`). `external_ref text null` (payment provider subscription id; null until Razorpay). `current_period_start timestamptz not null`, `current_period_end timestamptz null` (null = no end). `trial_ends_at timestamptz null`. `canceled_at timestamptz null`. `created_by_user_id uuid null` FK → `users(id)` (null for `system`). Keys: partial unique `(billing_account_id)` WHERE `status in ('trialing','active','past_due')` (one current subscription per account). Indexes: `(billing_account_id, created_at desc)` history. Never updated in place for plan changes: a change ends the old row (`canceled`/`expired`) and inserts a new one, so history is kept.

**`entitlement_overrides`** (Class B). `billing_account_id uuid not null` FK → `billing_accounts` CASCADE. `workspace_id uuid null` (null = whole account; set = that workspace only; composite FK to `workspaces` when set). `key text not null`. `limit_value integer null`, `enabled boolean not null default true`. `reason text not null` check 1–200. `expires_at timestamptz null`. `created_by_user_id uuid not null`. Keys: `unique (billing_account_id, workspace_id, key)` with `NULLS NOT DISTINCT` (Postgres 15+; Drizzle `unique().nullsNotDistinct()`; verify the Supabase version in SP-05), so there is one override per account, workspace and key. Replacing an override updates that row.

**Changes to existing tables.** `workspaces.billing_account_id uuid not null` FK → `billing_accounts` NO ACTION, index `(billing_account_id)`. No backfill is needed: no workspace tables exist today (`02` §0), so the column is `not null` from the first migration.

### 4a. The plan catalogue config (`plans.config.ts`)

A typed, Zod-validated file in the API's entitlements module (values below are **placeholders**, not decisions; the real numbers come from Q-35).

```ts
export const planCatalogue = {
  signup: { initialPlan: 'base', trialPlan: null },      // set trialPlan: 'pro' to start new accounts on a Pro trial
  plans: [
    { code: 'base', name: 'Base', trialDays: null, entitlements: {
        'workspaces.max': { limit: 1 }, 'members.max': { limit: 2 }, 'channels.max': { limit: 2 },
        'channel.whatsapp': { enabled: true }, 'channel.instagram': { enabled: true }, 'inbox.enabled': { enabled: true },
        'quickReplies.max': { limit: 20 }, 'products.max': { limit: 50 },
        'orders.max': { limit: 100, period: 'month', anchor: 'calendar' } } },
    { code: 'pro', name: 'Pro', trialDays: 14, entitlements: { /* … same keys; limit: null means unlimited */ } },
  ],
};
```

- **Sync script** (`pnpm --filter api plans:sync`): dry run by default, printing the diff; `--apply` writes. For each plan it compares the config with the latest active version; if any value differs it inserts version N+1 and its entitlement rows and leaves the old version untouched. A plan removed from the config is retired, never deleted. The default plan is set from `signup.initialPlan`.
- **Existing subscribers stay on their version** unless the script runs with `--move-subscribers <code>`, which moves that plan's current subscriptions to the new version in batches (use for the free plan so everyone gets the new numbers; leave off for paid plans that were sold at the old numbers).
- **Validation at load** (fail visibly, also at API startup): every key is in the registry; `created` keys have a period; `current` keys have none; exactly one default exists in the database; `signup.initialPlan` and `signup.trialPlan` exist; a trial plan has `trialDays`.
- **Account creation** (`ensureBillingAccount`): if `signup.trialPlan` is set, the subscription starts `trialing` on that plan with `trial_ends_at = now + trialDays`; otherwise it starts `active` on `signup.initialPlan`. When the trial passes, resolution falls back to the free plan (§4 resolution).
- The admin assigns a plan to an account by `code` (latest active version) or by explicit version; the admin can start a trial for an account when the plan has `trialDays`.

**Effective plan resolution** (one function, `resolveEntitlements(accountId, workspaceId?)`):
1. Read account status. For a suspended account, set `writesAllowed = false` and zero all creation limits; no override can change that. Resolve only `inbox.enabled` for reads using steps 2–5. Other write flags are off. For an active account, resolve the whole map.
2. Load the account's current subscription (`trialing`, `active`, `past_due`). If none, or `current_period_end` has passed, or a `trialing` row has `trial_ends_at` in the past: use the **free default plan**. Expiry is computed at read time; no job is needed for correctness.
3. Load `plan_entitlements` of that plan version into a map.
4. Apply non-expired overrides (workspace-specific beats account-wide).
5. Missing key → not entitled.

The resolved map is cached per request only (no cross-request cache in P0; the query is two indexed lookups). Do not cache in Redis until measured.

## 5. Enforcement

### 5.1 One helper, used at every creation point

```
assertEntitled(tx, { accountId, workspaceId?, key })        // flags
assertWithinLimit(tx, { accountId, workspaceId?, key })     // counts, throws plan_limit_reached
```

`assertWithinLimit` runs **inside the creating transaction**:
1. Lock the counted parent row `FOR UPDATE`: the `billing_accounts` row for account-scope keys (`workspaces.max`); the `workspaces` row for workspace-scope keys.
2. Resolve the effective limit (§4). `null` → allowed.
3. Count current usage with an indexed query on the tenant keys.
4. If `count >= limit` throw `PlanLimitReachedError { key, limit, current }`; else the caller inserts.

**Lock order** (to avoid deadlocks, with `02` §2.1): `billing_accounts` → `workspaces` → `inbox_channels` → `inbox_contacts` → `inbox_conversations` when those locks are needed. No code takes an earlier lock while holding a later one.

### 5.2 Error mapping

`403 plan_limit_reached` with `{ error: { code, message, fields: { key, limit, current } } }` and `403 feature_not_in_plan` with `fields: { key }`. Suspended-account writes use `403 account_suspended` with no upgrade prompt. Plan errors are distinct from `forbidden` (role) so the app can show an upgrade prompt instead of "no permission".

### 5.3 Enforcement points

| Point | Key | Check when |
|---|---|---|
| `POST /api/workspaces` | `workspaces.max` | In the create transaction, account row locked |
| Invitation create | `members.max` | Counts active members + pending invitations, workspace row locked |
| Invitation accept | `members.max` | Counts active members only, re-checked (plan may have dropped since the invite) |
| Channel connect: WhatsApp complete, Instagram callback (the moment a channel row is created or a disconnected one is reactivated) | `channels.max`, `channel.whatsapp` / `channel.instagram` | In the transaction that creates the channel. Reconnect of an existing connected channel (token refresh) never counts |
| Every inbox route | `inbox.enabled` | In `requireWorkspace` (flag only; no count) |
| Quick reply create | `quickReplies.max` | Create transaction |
| Product create (future module) | `products.max` | Module calls the helper |
| Order create (future module) | `orders.max` | Module calls the helper; period boundaries in workspace timezone |

Suspension adds a separate write guard: after auth and role checks, reject member-initiated mutations (including replies and private notes) with `403 account_suspended` before writing or enqueuing work. Keep the normal read requirements: active membership, permissions, rollout enablement and effective `inbox.enabled`. A plan or override cannot bypass the write guard. Inbound webhook ingestion and platform administration do not use this guard. Reply and read routes do not consume creation quotas.

### 5.4 Downgrade and expiry behaviour (EN-7)

- Existing channels, members and workspaces stay active. New creation is blocked once usage ≥ the new limit.
- A disconnected channel that is **reactivated** counts as a new channel.
- `inbox.enabled = false` is the one case that blocks existing use: routes return `403 feature_not_in_plan`. Webhooks still ingest and store so no customer message is lost (the data is there when the plan returns).
- The app shows "You are over your plan limit" (usage > limit) without removing anything.

## 6. API

| Method & path | Purpose |
|---|---|
| `GET /api/workspaces` | Existing; each item gains `plan: { code, name }` |
| `GET /api/workspaces/:workspaceId/plan` | Effective entitlements and live usage for the workspace and its account, e.g. `{ plan, entitlements: [{ key, type, limit, enabled, usage }] , overLimit: boolean }`. Any active member. `Cache-Control: private, no-store` |
| **Admin (platform admin only; existing `admin` module style)** `GET /api/admin/plans` | Read the catalogue (versions, entitlements, subscriber counts). Read-only: plans are written only by the config sync (EN-11) |
| `GET /api/admin/billing-accounts?q=` · `GET …/:accountId` | Find an account (by owner email), see subscription, usage, overrides |
| `PUT /api/admin/billing-accounts/:accountId/subscription` | Assign or change plan by code/version, optionally as a trial (ends the old subscription, inserts a new one) |
| `PUT /api/admin/billing-accounts/:accountId/status` | Suspend / reactivate |
| `POST /api/admin/billing-accounts/:accountId/overrides` · `DELETE …/overrides/:overrideId` | Custom limits with a reason and optional expiry |

Every admin write writes an `audit_events` row (ids and keys only). Admin routes use the existing admin guard (`disableCookieCache`, verified email, `users.role = admin`). Plan rows are created only by the config sync (§4a), through ordinary ORM inserts.

## 7. Frontend

- The workspace context loads `GET …/plan` once per workspace and refetches after any creation that can change usage (create workspace, invite, connect channel).
- **Disabled-with-reason, not hidden:** a create button for a key at its limit stays visible, disabled, with "Your plan allows N." A flag that is off shows the feature with an upgrade note. (Hiding makes support harder; the server still refuses.)
- Every create flow also handles a server `plan_limit_reached` / `feature_not_in_plan` (races, stale cache) with the same prompt, never a generic error.
- Upgrade action: deferred (Q-40). P0 shows the plan, each limit with usage, and an over-limit banner; it builds no upgrade or payment UI.
- Platform admin screens live under the existing `admin` route: plan list (read-only), account lookup, assign plan or trial, overrides, suspend.
- Strings go through the typed strings module; no plan names or numbers are hard-coded in the app.

## 8. Test cases (EN-T)

1. A new user's first workspace creation creates a billing account, a default-plan subscription and an owner membership in one transaction.
2. With `workspaces.max = 1`, a second create returns 403 `plan_limit_reached` with `{ key, limit: 1, current: 1 }`.
3. Two parallel creates with one slot left: exactly one succeeds (real Postgres).
4. `members.max` counts pending invitations at invite time; accepting re-checks and fails if the plan dropped.
5. A missing entitlement row means not entitled (flag off, limit 0).
6. `limit_value = null` is unlimited; `0` blocks every create.
7. An override beats the plan; an expired override is ignored; a workspace override applies only to that workspace.
8. Disconnect then reconnect counts as a new channel; a token refresh does not.
9. Downgrade: existing channels keep working, new connect is refused, the plan endpoint returns `overLimit: true`.
10. `channel.instagram` off: Instagram connect returns `feature_not_in_plan`; WhatsApp is unaffected.
11. `inbox.enabled` off: inbox routes 403, but a webhook for that workspace is still stored.
12. With rollout and `inbox.enabled` on, a suspended member can read the inbox. Create, reply and private note requests are refused even with active account or workspace overrides; no write or enqueue occurs.
13. Subscription change keeps history (old row ended, new row inserted); the partial unique index prevents two current subscriptions.
14. Non-admin cannot call admin routes (403); each admin write produces one audit row.
15. Lock order test: concurrent workspace-create and channel-connect do not deadlock.
16. The plan endpoint is never cached and shows live usage.
17. Config sync: unchanged values insert nothing; one changed number inserts version N+1 and leaves version N untouched; `--move-subscribers` moves only that plan's current subscriptions.
18. Config validation: a `created` key without a period, a `current` key with a period, an unknown key, a missing default plan and a trial plan without `trialDays` each fail at load.
19. `orders.max` with `month` + `calendar`: orders on the last second of a month in the workspace timezone count for that month, the next second for the next; `year` and `lifetime` count correctly; a cancelled order still counts.
20. A `trialing` subscription past `trial_ends_at` resolves to the free default plan without any job running; assigning a trial replaces the old subscription.

## 9. Risks

- **Config and database drift:** prevented by one writer (the sync script) and a startup check; a deploy that changes the config without running the sync leaves the old versions in force, and the startup check logs the pending diff.

- **Counting at scale:** counts are indexed per tenant and small (limits are tens, not millions); `orders.max` counts by `(workspace_id, created_at)` index when the orders module lands.
- **Lock contention:** account/workspace row locks are held only for the create transaction. Creation is rare compared with messages, and messages never take these locks.
- **Plan drift:** retiring a version does not move subscribers; moving is an admin action.
- **Billing later:** Razorpay webhooks will write `subscriptions` rows (`source = razorpay`, `external_ref`). Webhook design is its own task set and is out of this plan.
