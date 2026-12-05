# 07 — Plans and entitlements

> Status: PLAN. Specification only, except `apps/api/src/modules/entitlements/plansCatalogue.ts`, which holds dummy dev plan values until Q-35b (`06`). No migration is generated and no plan is seeded. Plan numbers are not real until Q-35b. Decision `DEC-12` (`01`). Tasks `ENT-01`…`ENT-07` (`05`).
> This is SellerDesk's own subscription billing: what a business pays SellerDesk for plan limits. It is not seller-to-customer billing (invoices, payments, refunds), which belongs to the commerce modules. No payment gateway exists or is designed here; Razorpay is future work. No prices are defined. If prices are added later they are integer minor units (paise) with an explicit currency.

## 1. Purpose and rules

Plans cap how many of each item a workspace can create and which provider features it can use. The server enforces the cap inside the transaction that creates the item. The `EN-` rules below are the binding rules for the `ENT-` tasks. Do not confuse them with the tasks.

| ID    | Rule                                                                                                                                                                                                                                           |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EN-1  | Limits and feature flags are enforced on the server, inside the creating transaction (§5.1). The client may disable controls early but never decides.                                                                                          |
| EN-2  | A workspace is billed to its billing account, which is the creator's. Membership and role changes do not change billing (`08` §1.2).                                                                                                           |
| EN-3  | Downgrade, override removal, trial end and suspension never delete or hide data. They only block new creates or new writes (§5.4).                                                                                                             |
| EN-4  | Only a platform admin (`users.role = admin`, verified email) writes plans, subscriptions, overrides or suspension. No workspace role has plan write rights.                                                                                    |
| EN-5  | Any member with `plan.view` reads the workspace plan and its usage (§6.1).                                                                                                                                                                     |
| EN-6  | Platform admins get billing data only, never workspace content (`02` Q-DB-20).                                                                                                                                                                 |
| EN-7  | An override belongs to one billing account, optionally to one of its workspaces, and always has a reason and an expiry (ASSUMED — confirm (A9)).                                                                                               |
| EN-8  | A plan version is immutable. A changed value is a new version, written by `plans:sync` (§4a).                                                                                                                                                  |
| EN-9  | When a subscription ends without a replacement (trial end), the billing account falls back to the configured free default plan. An admin replacement inserts the chosen plan in the same transaction and never falls back. Nothing is deleted. |
| EN-10 | A suspended billing account refuses new writes. Reads continue (§5.2, §5.4).                                                                                                                                                                   |
| EN-11 | No route creates or edits plans. The catalogue changes only through `plans:sync` (§4a, §6.2).                                                                                                                                                  |
| EN-12 | Each `orders.max` has a `period` (`day`, `week`, `month`, `year`, `lifetime`) and an `anchor` (`calendar` or `subscription`).                                                                                                                  |
| EN-13 | A plan may set `trialDays`. Only a plan with `trialDays` can be assigned as a trial. `signup.initialPlan` and an optional `signup.trialPlan` are configuration switches. Trial end falls back to the free default plan automatically (EN-9).   |

## 2. Concepts

| Term            | Meaning                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Billing account | One per creator user, created by `ensureBillingAccount` (§5.2). Holds the plan for every workspace that user created (ASSUMED — confirm (A1)). |
| Plan version    | An immutable row identified by `code` and `version`. Exactly one non-retired version is the default (the free plan).                           |
| Subscription    | The plan version a billing account is on. One current row (`ended_at` is null). Rows are never deleted.                                        |
| Trial           | A subscription with `trial_ends_at`, created from a plan that has `trialDays`.                                                                 |
| Override        | A temporary value for one key, scoped to the billing account or to one of its workspaces (EN-7).                                               |
| Suspension      | `billing_accounts.status = suspended` (EN-10).                                                                                                 |
| Usage           | A live count from the owning tables, taken when a check runs. There is no usage table, so usage cannot drift from the data.                    |

Tenancy: billing tables are keyed by `billing_account_id`, which is the first parameter of their repository functions. Workspace checks take `workspaceId` first and resolve the billing account from the workspace row (`01` §6, rule 1).

## 3. Entitlement key registry

The registry is one list in `@repo/contracts` (FND-16). A key outside it fails config validation (§8 case 17). The same key names are used in the config, the database and the API.

| Key                 | Kind                      | Scope                                    | Usage counted                                                                | Enforced by                                                                       |
| ------------------- | ------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `workspaces.max`    | limit                     | billing account (ASSUMED — confirm (A2)) | Workspaces with this `billing_account_id` and `status = active`              | `POST /api/workspaces` (FND-07), account-scoped helper (§5.2)                     |
| `members.max`       | limit                     | workspace (ASSUMED — confirm (A2))       | Active memberships plus pending invitations (not accepted, not revoked) (A3) | Invitation create (FND-17). Accept re-checks active memberships only              |
| `channels.max`      | limit                     | workspace (ASSUMED — confirm (A2))       | Channels whose status is not `disconnected`                                  | WhatsApp complete (META-09); Instagram callback (META-11). A refresh never counts |
| `quickReplies.max`  | limit                     | workspace (ASSUMED — confirm (A2))       | Quick-reply rows                                                             | Quick-reply create (API-07)                                                       |
| `products.max`      | limit                     | workspace (ASSUMED — confirm (A2))       | Non-archived products                                                        | None yet. No products task exists in `05` (gap, §11)                              |
| `orders.max`        | limit, `period`, `anchor` | workspace (ASSUMED — confirm (A2))       | Orders created in the current period (EN-12, A18)                            | None yet. No orders task exists in `05` (gap, §11)                                |
| `inbox.enabled`     | feature                   | workspace                                | Not applicable                                                               | `assertEntitled` on inbox write routes (FND-06, §5.3)                             |
| `channel.whatsapp`  | feature                   | workspace                                | Not applicable                                                               | WhatsApp complete (META-09)                                                       |
| `channel.instagram` | feature                   | workspace                                | Not applicable                                                               | Instagram callback (META-11)                                                      |

A limit value is an integer ≥ 0, or `null` meaning "not counted" (ASSUMED — confirm (A4)). `0` refuses every create. `period` and `anchor` apply only to `orders.max`. A `day`, `week`, `month` or `year` window starts at the anchor. `calendar` means the calendar period in the workspace timezone. `subscription` means the start of the current subscription (ASSUMED — confirm (A18)). `lifetime` counts all orders.

## 4. Schema

Five tables (`ENT-01`). Each has RLS enabled and no client policy. Columns are snake_case here. The config and the API use camelCase.

| Table                   | Columns and constraints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `billing_accounts`      | `id uuid` pk. `owner_user_id uuid null` FK `users(id)` ON DELETE SET NULL (ASSUMED — confirm (A1); see §11 for the alternative). `status text` check (`active`, `suspended`). Timestamps. Partial unique `(owner_user_id)` where not null.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `plans`                 | `id` pk. `code text` (from the config). `version integer` ≥ 1. `name text`. `is_default boolean`. `trial_days integer null` ≥ 1. `retired_at timestamptz null`. `created_at`. Unique `(code, version)`. Partial unique index on `is_default` where `is_default and retired_at is null` (one active default plan). Only `retired_at` may change after insert (EN-8).                                                                                                                                                                                                                                                                                                   |
| `plan_entitlements`     | `plan_id` FK (ON DELETE RESTRICT). `key text` (registry). `limit_value integer null` ≥ 0. `enabled boolean null`. `period text null` check (`day`, `week`, `month`, `year`, `lifetime`), `orders.max` only. `anchor text null` check (`calendar`, `subscription`), `orders.max` only. Unique `(plan_id, key)`. Check: a limit row sets `limit_value`; a feature row sets `enabled`.                                                                                                                                                                                                                                                                                   |
| `subscriptions`         | `billing_account_id` FK. `plan_id` FK (the exact version). `status text` check (`active`, `trialing`). `trial_ends_at timestamptz null`, set exactly when `trialing`. `started_at timestamptz`. `ended_at timestamptz null` (null = current). `ended_reason text null` check (`replaced`, `trial_ended`). `assigned_by_user_id uuid null` FK `users(id)` ON DELETE SET NULL (null for signup). Partial unique `(billing_account_id)` where `ended_at is null` (one current subscription). Rows are never deleted.                                                                                                                                                     |
| `entitlement_overrides` | `billing_account_id` FK. `workspace_id uuid null` FK `workspaces(id)`, added in the ENT-01 migration, after FND-05 has created `workspaces` (§11, A11). The service checks that the workspace belongs to the billing account. `key text` (registry). `limit_value integer null`. `enabled boolean null`. `reason text` with a maximum length (`<REASON_MAX_TBD>`, ASSUMED — confirm (A9)). `expires_at timestamptz not null` (ASSUMED — confirm (A9)). `set_by_user_id uuid null` FK `users(id)` ON DELETE SET NULL. `created_at`. Unique `(billing_account_id, workspace_id, key)` NULLS NOT DISTINCT. Removal deletes the row; the audit row keeps the record (§9). |

## 4a. Plan catalogue config and sync

- **Source.** One typed file, `apps/api/src/modules/entitlements/plansCatalogue.ts` (camelCase, `AGENTS.md` §3), exporting `PLANS_CATALOGUE`. It is the only catalogue source (Q-35). ENT-07 adds Zod validation and the startup checks. The database copy is written only by the sync (EN-8, EN-11).
- **Dev values.** The file ships dummy values for `free` (default), `trial`, `basic` and `pro`, so local development and the M1 workspace demo can run. Free has small limits, basic mid-sized and pro large. The file header flags them as dummy. Today every plan sets `inbox.enabled: true`, so the flag restricts nothing yet; enforcement on inbox writes comes later (§5.3). They are not plan numbers. Real values come from Q-35b and are edited in the file. Tests use their own fixture values and never read the catalogue (`05` header). Production guard: A13.
- **Shape.** Mirrors `PlanCatalogueConfig` in the file. Angle brackets name value types:

```text
signup:
  initialPlan: <code>                   # the free default plan
  trialPlan: <code>                     # optional; omit to switch signup trials off
plans:
  - code: <code>
    name: <text>
    isDefault: <boolean>                # exactly one non-retired plan
    trialDays: <integer ≥ 1 | null>
    retired: <boolean>
    entitlements:
      workspaces.max: <integer ≥ 0 | null>
      members.max: <integer ≥ 0 | null>
      channels.max: <integer ≥ 0 | null>
      quickReplies.max: <integer ≥ 0 | null>
      products.max: <integer ≥ 0 | null>
      orders.max: { limit: <integer ≥ 0 | null>, period: <period>, anchor: <anchor> }
      inbox.enabled: <boolean>
      channel.whatsapp: <boolean>
      channel.instagram: <boolean>
```

- **Sync command.** `pnpm --filter @repo/api plans:sync`. A dry run is the default: it prints the planned changes and writes nothing. `--apply` writes them. `--move-subscribers <code>` moves each current subscription on an older version of `<code>` to its newest version. In one transaction it ends the old row (`ended_reason = replaced`) and inserts a new row for the newest version, copying `status` and `trial_ends_at`. No row is deleted (§4; ASSUMED — confirm (A12)). Without it, existing subscribers keep their version.
- **Write rules.** An unchanged plan causes no write, so a re-run is idempotent. A changed entitlement or `trialDays` inserts `version + 1`, and the old version stays. `retired: true` sets `retired_at`. Plans absent from the file are left alone. `--apply` does not refuse dummy values. It writes what the file says, so production use waits for Q-35b (A13).
- **Startup validation.** The API refuses a config that has a key outside the registry, a `period` or `anchor` on any key other than `orders.max` or an invalid value of either, zero or more than one non-retired default plan, a `signup.initialPlan` that is missing or retired, or a `signup.trialPlan` without `trialDays` of at least 1. The dummy catalogue in `plansCatalogue.ts` passes these checks.
- **Audit.** The sync writes no audit row, because `02` §1.5 has no plan action (A14).

## 5. Enforcement

### 5.1 Creation transaction and lock order

The lock order is **billing account → workspace**, everywhere. Every creating transaction runs these steps in one database transaction:

1. `ensureBillingAccount` for the creator, when the path needs it.
2. Lock the billing account row (`SELECT … FOR UPDATE`) when the check is per account (`workspaces.max`).
3. Lock the workspace row when the check is per workspace (`members.max`, `channels.max`, `quickReplies.max`, `products.max`, `orders.max`). This is the lock FND-17 already takes for the last-owner check (ASSUMED — confirm (A2)).
4. `assertEntitled` and the limit helper for the key: `assertWithinAccountLimit` for `workspaces.max`, `assertWithinLimit` for the others. Their counts run inside the same transaction.
5. Insert the row, then the audit row when the action has one (`02` §1.1).

Example, workspace create (FND-07): `ensureBillingAccount` → lock the account (no workspace row exists yet) → `assertWithinAccountLimit(workspaces.max)` → insert the workspace and the creator's `owner` membership → audit `workspace.created`. Reads take no lock.

### 5.2 Resolver and helper contract

```text
resolveEntitlements(db, workspaceId, now) -> EffectiveEntitlements
  status: suspended | trialing | active
  trialEndsAt: timestamp | null
  per key: { source: plan | override, limit | enabled, period?, anchor?, overrideExpiresAt? }

assertEntitled(tx, workspaceId, featureKey)    throws FeatureNotInPlanError
assertWithinLimit(tx, workspaceId, limitKey)   throws PlanLimitReachedError    workspace-scoped keys
assertWithinAccountLimit(tx, billingAccountId, limitKey)   throws PlanLimitReachedError    workspaces.max only
ensureBillingAccount(tx, userId) -> billingAccountId
countUsage(tx, workspaceId, limitKey) -> integer    one repository function per workspace-scoped key
countAccountUsage(tx, billingAccountId, limitKey) -> integer    workspaces.max only
```

Rules:

- **Resolution order, per key.** (1) A suspended account has every feature off and every limit at 0 (EN-10, A6). (2) A trial whose `trial_ends_at` has passed resolves to the free default plan, and so does a subscription that ends without a replacement (EN-9, A7). An admin replacement resolves to the chosen plan, never to free. (3) An unexpired override for the workspace beats an unexpired account-wide override (`workspace_id` null), which beats the plan value (A10).
- **`assertWithinLimit`.** A `null` limit passes. Otherwise the helper counts usage and throws when `current >= limit`, so `0` always throws.
- **`assertEntitled`.** Throws when the effective feature is off.
- **`ensureBillingAccount`.** Creates the account and its signup subscription when missing (A8). A concurrent first insert loses on the unique `owner_user_id` index and re-reads.
- **Account-scoped limit (`workspaces.max`).** The check runs before a workspace exists, so `assertWithinAccountLimit` and `countAccountUsage` take `billingAccountId`. They count workspaces with that `billing_account_id` and `status = active`, under the account lock from §5.1. Workspace-scoped helpers handle every other key.
- **Materialising fallbacks.** The resolver never writes. The first write that locks the billing account after a trial ends without a replacement ends the current row (`ended_reason = trial_ended`) and inserts a subscription to the free default plan (A7).
- **Errors.** Both helpers throw typed errors that the error handler maps to 403 (§5.4).

### 5.3 Gates by route and task

| Route or task                                         | Check                                    | Key                                 | Notes                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------------------- | ---------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/workspaces` (FND-07)                       | `assertWithinAccountLimit`               | `workspaces.max`                    | Account lock first (§5.1). No workspace lock, because the row does not exist yet.                                                                                                                                                                                                                              |
| `POST …/invitations` (FND-17)                         | `assertWithinLimit`                      | `members.max`                       | Counts active memberships plus pending invitations. Workspace lock.                                                                                                                                                                                                                                            |
| `POST …/invitations/accept` (FND-17)                  | `assertWithinLimit`                      | `members.max`                       | Counts active memberships only.                                                                                                                                                                                                                                                                                |
| Inbox write routes, after membership (FND-06)         | `assertEntitled`                         | `inbox.enabled`                     | 403 `feature_not_in_plan`. Reads on the same routes are not gated (EN-3, EN-10). A non-member or unknown workspace still gets 404 `workspace_not_found` (`01` §5.1). Plan entitlements are the only per-workspace inbox access control beyond membership and permissions; there is no separate allowlist (A5). |
| `POST …/channels/whatsapp/complete` (META-09)         | `assertEntitled` and `assertWithinLimit` | `channel.whatsapp`, `channels.max`  | Inside the transaction that creates or reactivates the channel. A refresh never counts.                                                                                                                                                                                                                        |
| `GET /integrations/meta/instagram/callback` (META-11) | `assertEntitled` and `assertWithinLimit` | `channel.instagram`, `channels.max` | Same rule as WhatsApp, inside the channel-creating transaction.                                                                                                                                                                                                                                                |
| `POST …/quick-replies` (API-07)                       | `assertWithinLimit`                      | `quickReplies.max`                  | Workspace lock.                                                                                                                                                                                                                                                                                                |
| Disconnect, health, channel list (API-05, META-10)    | none                                     | —                                   | Disconnect frees a `channels.max` slot (§8 case 19).                                                                                                                                                                                                                                                           |
| Order and product creation                            | none yet                                 | `orders.max`, `products.max`        | Gap (§11).                                                                                                                                                                                                                                                                                                     |
| Messages, conversations, templates, customers         | none                                     | —                                   | The docs set no limit for these.                                                                                                                                                                                                                                                                               |

### 5.4 Over-limit, downgrade, trial end and suspension

| Event                           | Effect                                                                                                                                                                                                                                                                                 |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Downgrade, or override removed  | Nothing is deleted or hidden (EN-3). `current > limit` shows `overLimit: true` (§6.1). New creates over the limit fail with `plan_limit_reached`.                                                                                                                                      |
| Trial end without a replacement | Falls back to the free default plan (EN-9). Written by the next locking write (§5.2). An admin replacement applies its chosen plan at once and never falls back (EN-9).                                                                                                                |
| Suspension                      | Writes fail. Reads return 200. Existing channels stay connected (A6). A suspended account has no new error code (gap, §11). Helpers return the existing codes: `feature_not_in_plan` for features and `plan_limit_reached` with `limit: 0` for limits. Reactivation restores the plan. |

Error bodies follow the envelope in `01` §5.1. Both codes return HTTP 403 (`01` §5.3):

```text
{ "error": { "code": "plan_limit_reached", "message": "<text>", "fields": { "key": "<registry key>", "limit": <n>, "current": <n> } } }
{ "error": { "code": "feature_not_in_plan", "message": "<text>", "fields": { "key": "<registry key>" } } }
```

## 6. API

### 6.1 Member read: `GET /api/workspaces/:workspaceId/plan`

- **Middleware.** `requireAuth`, `requireWorkspace`, then `requirePermission('plan.view')`. `plan.view` is held by every role (`08` §1.1). A non-member or unknown workspace returns 404 `workspace_not_found`. The response carries `Cache-Control: private, no-store` (`05` ENT-03).
- **`GET /api/workspaces` items** carry a `plan` summary: `{ code, name, status, trialEndsAt }` (A17).
- **Response shape (sketch):**

```text
{
  "plan": { "code": "<string>", "name": "<string>", "version": <n>, "isDefault": <boolean> },
  "status": "active" | "trialing" | "suspended",
  "trialEndsAt": "<ISO-8601 UTC>" | null,
  "entitlements": [
    { "key": "<limit key>", "kind": "limit", "limit": <n> | null, "current": <n>, "overLimit": <boolean>,
      "period": "<period>" | null, "anchor": "<anchor>" | null,
      "source": "plan" | "override", "overrideExpiresAt": "<ISO-8601 UTC>" | null },
    { "key": "<feature key>", "kind": "feature", "enabled": <boolean>, "source": "plan" | "override" }
  ]
}
```

- `current` comes from `countUsage`. The response has no prices and no other tenant's data.

### 6.2 Platform-admin routes

These routes sit in the existing admin module, which is mounted at `/api/auth/admin` in `apps/api/src/modules/auth/router.ts` (ASSUMED — confirm (A15)). The guard matches `createAdminRoutes`: a session with a verified email and `role = admin`, 401 without a session, 403 otherwise, and `Cache-Control: private, no-store`. Paths below are relative to `/api/auth/admin`.

| Method and path                                                    | Purpose                                                                                                                                                                                                                                                         | Audit (§9)                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `GET /plans`                                                       | Read-only catalogue: plan versions, default flag, retired flag and entitlements.                                                                                                                                                                                | none                            |
| `POST /billing-accounts/lookup`                                    | Body `{ ownerEmail }`. Returns the account summary, or 404 `not_found`. POST keeps the email out of URLs and logs (`01` §5.8).                                                                                                                                  | none                            |
| `GET /billing-accounts/:billingAccountId`                          | Status, current subscription, subscription history, overrides and workspace count.                                                                                                                                                                              | none                            |
| `POST /billing-accounts/:billingAccountId/subscription`            | Body `{ planCode, planVersion?, trial? }`. In one transaction, ends the current row (`replaced`) and inserts the new one. `trial: true` requires `trialDays` on that version and sets `trial_ends_at`. A retired version returns 422 `validation_failed` (A16). | `billing.subscription_assigned` |
| `POST /billing-accounts/:billingAccountId/suspend`                 | Sets the account to `suspended`.                                                                                                                                                                                                                                | `billing.account_suspended`     |
| `POST /billing-accounts/:billingAccountId/reactivate`              | Sets the account to `active`.                                                                                                                                                                                                                                   | `billing.account_reactivated`   |
| `POST /billing-accounts/:billingAccountId/overrides`               | Body `{ key, workspaceId?, limitValue or enabled, reason, expiresAt }`. The workspace must belong to the account, or the route returns 404 `workspace_not_found` (A16).                                                                                         | `billing.override_set`          |
| `DELETE /billing-accounts/:billingAccountId/overrides/:overrideId` | Deletes the override row.                                                                                                                                                                                                                                       | `billing.override_removed`      |

No route creates or edits plans (EN-11). The admin screens are in §7.

## 7. UI

- **Plan screen**, `(workspace)/settings/plan.tsx` (`04` §1 routes table). Shows the current plan, status, trial end, and each entitlement with usage and limit. An over-limit banner shows when any entitlement has `overLimit`. There is no upgrade action and no payment in P0 (Q-40). Every role with `plan.view` can open it.
- **`usePlanLimit(key)`** (ENT-05). Returns `{ allowed, limit, current, reason }` from the plan query. Create controls are disabled with the reason when `current >= limit` or the feature is off. The server still decides. A `plan_limit_reached` or `feature_not_in_plan` response shows the same prompt. The plan query is refetched after create, invite and connect (`05` ENT-05). Its key follows the `[module, resource, workspaceId]` convention in `05` UI-01 (A21).
- **Admin screens**, `admin/plans` and `admin/accounts` (`04` §1 routes table; ENT-06). Read-only plan list, account lookup by owner email, assign plan or trial, overrides with reason and expiry, suspend and reactivate. The client admin guard is a convenience only. §6.2 decides.

## 8. Test cases

Each line is a real-Postgres or RNTL case as named in `05`. Numbering is reconstructed from the case labels in `05` (A19).

| #   | Case                                                                                                                                                                                                          | Source                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1   | A caller with no session, an unverified email or a non-admin role gets 401 or 403 on every §6.2 route. A workspace member cannot reach them.                                                                  | ENT-04                    |
| 2   | Parallel creates at limit minus one: exactly one succeeds and the other gets `plan_limit_reached`.                                                                                                            | ENT-02 (parallel creates) |
| 3   | Lock order: two concurrent creates on one account take the account lock first, with no deadlock against a workspace-scoped write.                                                                             | ENT-02 (lock order)       |
| 4   | Assigning a plan ends the current row and inserts a new one. History is kept.                                                                                                                                 | ENT-04                    |
| 5   | A `null` limit is not counted, so the create succeeds.                                                                                                                                                        | ENT-02 (null limit)       |
| 6   | A `0` limit refuses every create with `plan_limit_reached` and `current: 0`.                                                                                                                                  | ENT-02 (zero limit)       |
| 7   | Override precedence: a workspace override beats an account-wide override, which beats the plan. An override can raise or lower a value.                                                                       | ENT-02 (overrides)        |
| 8   | The database rejects a second current subscription for one account.                                                                                                                                           | ENT-01, ENT-04            |
| 9   | Downgrade: `current > limit` gives `overLimit: true`, new creates fail and no row is deleted.                                                                                                                 | ENT-03                    |
| 10  | Trial assignment sets `trial_ends_at`.                                                                                                                                                                        | ENT-04                    |
| 11  | A retired plan version cannot be newly assigned.                                                                                                                                                              | ENT-04                    |
| 12  | Override expiry and scope: an expired override is ignored, and a workspace override does not apply to another workspace of the account.                                                                       | ENT-02 (overrides)        |
| 13  | A feature flag that is off returns `feature_not_in_plan` with `fields.key` on a write route, and no row is written. The same route's read returns 200.                                                        | FND-06, META-09           |
| 14  | Trial end falls back to the free default plan on the next locking write. History is kept.                                                                                                                     | EN-9, EN-13               |
| 15  | Suspended account: writes are refused, reads return 200, and reactivation restores the plan.                                                                                                                  | ENT-02 (suspended)        |
| 16  | Plan read: `current` equals the live count, a non-member gets 404 `workspace_not_found`, and the response is `Cache-Control: private, no-store`.                                                              | ENT-03                    |
| 17  | Config validation rejects, at startup, a key outside the registry, an invalid `period` or `anchor`, zero or two default plans, and a trial plan without `trialDays`.                                          | ENT-07                    |
| 18  | Sync: a dry run writes nothing, an `--apply` re-run writes nothing, and a retired version is assignable only to existing subscribers.                                                                         | ENT-07                    |
| 19  | Counting rules: a refresh of a connected channel does not count, disconnect frees a `channels.max` slot, reconnect counts, invitations count toward `members.max`, and accept counts only active memberships. | META-09, META-11, FND-17  |
| 20  | Every admin write creates one `audit_events` row with `workspace_id` null, and only ids and keys in its metadata.                                                                                             | ENT-04                    |
| 21  | Constraints: `(code, version)` is unique, there is one default plan, and override uniqueness holds with a null workspace.                                                                                     | ENT-01                    |

## 9. Audit

Only the five `billing.*` actions listed in `02` §1.5 are used. Every row has `workspace_id` null, `actor_user_id` set to the admin, and metadata limited to ids and keys (`02` §1.5).

| Action                          | `target_type`          | `target_id`        | Metadata keys                                        |
| ------------------------------- | ---------------------- | ------------------ | ---------------------------------------------------- |
| `billing.subscription_assigned` | `billing_account`      | billing account id | `planCode`, `planVersion`, `trial`, `subscriptionId` |
| `billing.account_suspended`     | `billing_account`      | billing account id | none                                                 |
| `billing.account_reactivated`   | `billing_account`      | billing account id | none                                                 |
| `billing.override_set`          | `entitlement_override` | override id        | `key`, `workspaceId` (or null), `expiresAt`          |
| `billing.override_removed`      | `entitlement_override` | override id        | `key`                                                |

Not audited (A14): the plan sync, and the automatic trial or expiry fallback. The override `reason` is stored on the override row and is not copied into the audit metadata (A9).

## 10. Cited by

Every explicit citation of `07` in the other unified-inbox docs, with the `07` section or rule that satisfies it.

| #   | Citing location                         | Citation                                                                         | Satisfied by             |
| --- | --------------------------------------- | -------------------------------------------------------------------------------- | ------------------------ |
| 1   | `01` §1 DEC-12                          | Full design in `07`                                                              | §1, §2, §3, §5           |
| 2   | `01` §5.1 Roles bullet                  | Platform admins manage plans only (`07`)                                         | EN-4, EN-6, §6.2         |
| 3   | `01` §5.2 routes, plan row              | `GET …/plan` (`07` §6)                                                           | §6.1                     |
| 4   | `01` §5.2 routes, plan row              | Platform-admin plan routes in `07` §6                                            | §6.2                     |
| 5   | `01` §5.3 error codes                   | `plan_limit_reached` (`07`)                                                      | §5.2, §5.4               |
| 6   | `01` §5.3 error codes                   | `feature_not_in_plan` (`07`)                                                     | §5.2, §5.4               |
| 7   | `02` §1.1 `workspaces`                  | `billing_account_id` (`07` §4)                                                   | §4                       |
| 8   | `02` §1.1 Create                        | `workspaces.max` (`07`)                                                          | §3, §5.1                 |
| 9   | `02` §1.1 Platform admin                | Manages plans and subscriptions (`07`)                                           | EN-4, §6.2               |
| 10  | `02` Q-DB-15                            | Billing-account ownership reference (`07` §4)                                    | §4 (`owner_user_id`), A1 |
| 11  | `02` Q-DB-20                            | Manages plans and subscriptions only (`07`)                                      | EN-4, EN-6, §6.2         |
| 12  | `04` §1 routes, `settings/plan.tsx` row | PlanScreen (`07` §7)                                                             | §7                       |
| 13  | `04` §1 routes, `admin/plans` row       | Admin screens (`07` §7; ENT-06)                                                  | §7                       |
| 14  | `05` Phase 1 (ENT) header               | Spec file; dummy dev values in `plansCatalogue.ts`, tests use their own fixtures | Whole file; §4a          |
| 15  | `05` ENT-01                             | Spec `07` §4                                                                     | §4                       |
| 16  | `05` ENT-02                             | Spec `07` §3, §5.1, §5.2                                                         | §3, §5.1, §5.2           |
| 17  | `05` ENT-02 tests                       | `07` §8 cases 2, 3, 5, 6, 7, 12, 15                                              | §8                       |
| 18  | `05` ENT-03                             | Plan read `07` §6                                                                | §6.1                     |
| 19  | `05` ENT-03 tests                       | Over-limit after downgrade (case 9)                                              | §8 case 9                |
| 20  | `05` ENT-04                             | Admin routes `07` §6                                                             | §6.2                     |
| 21  | `05` ENT-04                             | No routes that create or edit plans (EN-11)                                      | EN-11, §4a, §6.2         |
| 22  | `05` ENT-07                             | Spec `07` §4a                                                                    | §4a                      |
| 23  | `05` ENT-07 tests                       | `07` §8 cases 17 and 18                                                          | §8                       |
| 24  | `05` ENT-01                             | `workspaces.billing_account_id` and overrides FK (`07` §4)                       | §4                       |
| 25  | `05` FND-06                             | `feature_not_in_plan` (`07` §5.3)                                                | §5.3                     |
| 26  | `05` FND-07                             | `assertWithinAccountLimit(workspaces.max)` (`07` §5.1)                           | §5.1                     |
| 27  | `05` FND-16                             | Key registry `07` §3                                                             | §3                       |
| 28  | `05` FND-17                             | `members.max` (`07` §5.3)                                                        | §5.3                     |
| 29  | `05` META-09                            | Channel limits (`07` §5.3)                                                       | §5.3                     |
| 30  | `06` Q-34                               | New `07-plans-and-entitlements.md`                                               | Whole file; §1           |
| 31  | `06` Q-35                               | `07` §4a, typed `plansCatalogue.ts`                                              | §4a                      |
| 32  | `06` Q-35b                              | Dummy dev values in `plansCatalogue.ts` (`07` §4a)                               | §4a, A13                 |
| 33  | `06` Q-36                               | `07` EN-12 and §3                                                                | EN-12, §3                |
| 34  | `06` Q-37                               | `07` EN-9                                                                        | EN-9, §5.4               |
| 35  | `06` Q-38                               | `07` EN-13 and §4a                                                               | EN-13, §4a               |
| 36  | `01` §5.1 status rules                  | Plan codes and the plan flag (`07`)                                              | §5.3, A5                 |
| 37  | `03` D4a                                | `plan_limit_reached`, `feature_not_in_plan` (`07`)                               | §5.3, §5.4               |
| 38  | `05` FND-06 entitlements                | Plan flag on inbox writes; reads not gated (`07` A5)                             | §5.3, A5                 |
| 39  | `06` Q-47                               | Membership 404, plan flag 403 on writes (`07` A5)                                | §5.3, A5                 |

Implicit dependencies (the text depends on this file but has no `07` token):

| Citing location                      | Dependency                                    | Satisfied by                     |
| ------------------------------------ | --------------------------------------------- | -------------------------------- |
| `02` §1.5 `audit_events` action list | Five `billing.*` actions                      | §9                               |
| `05` ENT-05                          | `usePlanLimit`, over-limit banner, no upgrade | §7                               |
| `05` API-05, API-07, META-11         | Limit and feature checks for these routes     | §5.3                             |
| `05` ENT-01 and ENT-04 tests         | Constraints and admin behaviour               | §8 cases 1, 4, 8, 10, 11, 20, 21 |
| `08` §1.1 `plan.view`                | Every role may read the plan                  | §6.1                             |

## 11. Assumptions to confirm

Every item below is ASSUMED and needs confirmation. Tags in the text refer to these IDs.

- **A1.** One billing account per creator user. `owner_user_id` is SET NULL on user deletion, which resolves the Q-DB-15 reference. The alternative, RESTRICT, blocks deletion while an account exists. That is a product call.
- **A2.** Scope per key, as in §3. `workspaces.max` counts per billing account. The other limits count per workspace. `DEC-12` does not settle this.
- **A3.** A pending invitation is one that is neither accepted nor revoked. Expiry does not remove it from the count.
- **A4.** `null` means "not counted". `0` refuses every create.
- **A5. Confirmed** (`06` Q-47). The plan feature `inbox.enabled` returns 403 `feature_not_in_plan` on inbox write routes; reads are not gated. Beyond membership and permissions, plan entitlements are the only per-workspace access control for the inbox, and there is no separate allowlist. A non-member or unknown workspace returns 404 `workspace_not_found` (`01` §5.1).
- **A6.** Suspension: features off, limits 0, existing channels stay connected, and reads continue. No new error code is added, because `01` §5.3 names the codes as binding.
- **A7.** Trial end (a subscription ending without a replacement) is evaluated when read. The fallback is written by the next locking write, which ends the current row (`ended_reason = trial_ended`) and inserts the free default. No audit row is written (A14). An admin replacement is not a fallback (EN-9).
- **A8.** `ensureBillingAccount` assigns `signup.trialPlan` as a trial when it is set, and otherwise `signup.initialPlan`. `signup.initialPlan` is the free default.
- **A9.** An override always has an `expiresAt`, so there are no permanent overrides. Its `reason` has a maximum length (`<REASON_MAX_TBD>`, to be set). Removal deletes the row.
- **A10.** An override can raise or lower a value. The workspace-scoped override takes precedence over the account-wide one.
- **A11. Resolved.** FND-05 creates `workspaces` before ENT-01 (`05` appendix). The `workspace_id` FK on overrides, and `workspaces.billing_account_id`, are therefore added in the ENT-01 migration.
- **A12.** Sync semantics: a value change makes version `n+1`, `retired: true` sets `retired_at`, and `--move-subscribers <code>` moves current subscriptions on older versions of that code to the newest version by ending the old row and inserting a new one (§4a).
- **A13.** Dev values: `plansCatalogue.ts` carries dummy codes and numbers so that local development and tests can run. `plans:sync --apply` does not refuse them. Production is gated instead: no production `--apply` until Q-35b supplies real values (`06`). This is a release check, not a code check.
- **A14.** No audit row is written for `plans:sync` or for the automatic trial or expiry fallback, because `02` §1.5 defines no action for either.
- **A15.** The admin routes mount at `/api/auth/admin`, the existing admin module (`apps/api/src/modules/auth/router.ts`). The route names in §6.2 are proposals.
- **A16.** Admin errors reuse existing codes: `validation_failed` (422) for a retired version, `workspace_not_found` (404) for a workspace outside the account, and `not_found` (404) for an unknown account.
- **A17.** The `status` values in §6.1 and the `plan` summary on `GET /api/workspaces` are the shapes I chose. They are not from the docs.
- **A18.** `orders.max` anchors: `calendar` is the calendar period in the workspace timezone, and `subscription` is the start of the current subscription.
- **A19.** The §8 case numbers are reconstructed from the labels in `05` (ENT-02 names seven numbers under five labels, and ENT-03 and ENT-07 name cases 9, 17 and 18). Unlabelled cases were assigned to fit.
- **A20.** Q-35b lists "WhatsApp/Instagram" among the plan numbers. This file treats them as on/off feature flags. If the numbers are per-provider channel caps, add `channels.whatsapp.max` and `channels.instagram.max` to the registry.
- **A21.** The plan query key `[module, resource, workspaceId]` follows `05` and is not yet confirmed in the repo. The catalogue path is `apps/api/src/modules/entitlements/plansCatalogue.ts` (camelCase, per `AGENTS.md` §3). It replaces the earlier name `plans.config.ts`.

Gaps (not assumptions, to resolve in other tasks):

- `products.max` and `orders.max` have no enforcing task in `05`.
- Suspension has no dedicated error code. A `billing_suspended` code would change `01` §5.3.
- Plan sync and automatic fallbacks have no audit action in `02` §1.5.
