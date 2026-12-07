# 07 — Plans and entitlements

> Status: PLAN, reduced for P0 by `D-64` (2026-12-07). It supersedes `D-57` and `Q-50` in part, and `DEC-12` (`01`) in part. P0 scope (ENT-01 and ENT-02 reduced, `05`; not yet implemented): `billing_accounts`, `subscriptions` and `workspaces.billing_account_id` (§4); the Basic plan assigned at the first workspace create (§5.2; there is no sign-up hook, D-64); and the `workspaces.max` check on `POST /api/workspaces` (§5.1). Everything marked **DEFERRED** is not built: the `plans` and `plan_entitlements` tables, `plans:sync` (§4a), `entitlement_overrides`, trials, the platform-admin billing routes (§6.2), the provider-event dedupe table, `GET …/plan` (§6.1), the purchase route (§6.3) and the plan-and-usage screen (§7). The read-only plan information screen is P0 (§7). Plan values are dummy until Q-35b (`06`). Tasks `ENT-01`…`ENT-07` (`05`).
> This is SellerDesk's own subscription billing: what a business pays SellerDesk for plan limits. It is not seller-to-customer billing (invoices, payments, refunds), which belongs to the commerce modules. No payment gateway exists; Razorpay is future work. Prices are dummy, proposed INR values in integer paise (`priceMinor`, `proposedPrice`). They are not real until Q-35b, and no plan can be bought yet (`purchaseEnabled` is false on every plan).

## 1. Purpose and rules

Plans cap how many of each item a workspace can create and which provider features it can use. The server enforces the cap inside the transaction that creates the item. The `EN-` rules below are the binding rules for the `ENT-` tasks. Do not confuse them with the tasks.

| ID    | Rule                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EN-1  | Limits and feature flags are enforced on the server, inside the creating transaction (§5.1). The client may disable controls early but never decides.                                                                                                                                                                                                                           |
| EN-2  | A workspace is billed to its billing account, which is the creator's. Membership and role changes do not change billing (`08` §1.2).                                                                                                                                                                                                                                            |
| EN-3  | Downgrade, override removal, a subscription ending and suspension never delete or hide data. They only block new creates or new writes (§5.4).                                                                                                                                                                                                                                  |
| EN-4  | Only a platform admin (`users.role = admin`, verified email) makes manual subscription assignments, overrides and suspensions (DEFERRED routes, §6.2). No admin edits the catalogue, which is code (EN-11). An owner or admin may buy a plan for their billing account, through the gateway only (`plan.purchase`, §6.3, DEFERRED). No other role has plan write rights (D-64). |
| EN-5  | Any member with `plan.view` reads the workspace plan and its usage (§6.1).                                                                                                                                                                                                                                                                                                      |
| EN-6  | Platform admins get billing data only, never workspace content (`02` Q-DB-20).                                                                                                                                                                                                                                                                                                  |
| EN-7  | An override belongs to one billing account, optionally to one of its workspaces, and always has a reason and an expiry (ASSUMED — confirm (A9)).                                                                                                                                                                                                                                |
| EN-8  | Each subscription row holds an immutable snapshot of its plan's limits, copied when the row is written. A changed catalogue value applies to new rows only. The plan version table and `plans:sync` are DEFERRED (§4a).                                                                                                                                                         |
| EN-9  | When a subscription ends without a replacement (canceled or expired), the billing account falls back to `DEFAULT_PLAN_CODE` (Basic). Revised by D-64: there are no trials, and the fallback trigger is ASSUMED (A23, `06` Q-57). An admin replacement inserts the chosen plan in the same transaction and never falls back. Nothing is deleted.                                 |
| EN-10 | A suspended billing account refuses new writes. Reads continue (§5.2, §5.4).                                                                                                                                                                                                                                                                                                    |
| EN-11 | No route creates or edits plans. The catalogue is `PLAN_CATALOGUE` in `@repo/contracts`; a change is a code change and a deploy (D-64). The DEFERRED `plans:sync` (§4a) would write immutable versions later.                                                                                                                                                                   |
| EN-12 | Each `orders.max` has a `period` (`day`, `week`, `month`, `year`, `lifetime`) and an `anchor` (`calendar` or `subscription`). Until the orders task adds them to the catalogue, `orders.max` means orders per calendar month (A18).                                                                                                                                             |
| EN-13 | DEFERRED future option. There are no trials in P0 (D-64). If trials return, a plan may set `trialDays`, and only such a plan can be a trial. Creating the billing account always assigns `DEFAULT_PLAN_CODE`.                                                                                                                                                                   |

## 2. Concepts

| Term            | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Billing account | One per creator user. Created by `ensureBillingAccount` the first time that user creates a workspace, in the same transaction as the workspace (§5.2, D-64). There is no sign-up hook, so until then there is no row; a read for such a user shows `DEFAULT_PLAN_CODE` and is not an error, and a write path may create the row through `ensureBillingAccount` (D-64). Holds the plan for every workspace that user created (ASSUMED — confirm (A1)). |
| Plan version    | DEFERRED. P0 identifies a plan by its `PlanCode` in `PLAN_CATALOGUE`. `DEFAULT_PLAN_CODE` is `basic`. The versioned table comes with `plans:sync`.                                                                                                                                                                                                                                                                                                    |
| Subscription    | The plan code and limits snapshot a billing account is on. One current row (`ended_at` is null). Rows are never deleted; a plan change ends the current row and inserts a new one.                                                                                                                                                                                                                                                                    |
| Trial           | REMOVED (D-64). No trial exists in P0. The former trial plan and the Growth trial are gone.                                                                                                                                                                                                                                                                                                                                                           |
| Override        | A temporary value for one key, scoped to the billing account or to one of its workspaces (EN-7). DEFERRED (D-64).                                                                                                                                                                                                                                                                                                                                     |
| Suspension      | `billing_accounts.status = suspended` (EN-10).                                                                                                                                                                                                                                                                                                                                                                                                        |
| Usage           | A live count from the owning tables, taken when a check runs. There is no usage table, so usage cannot drift from the data.                                                                                                                                                                                                                                                                                                                           |

Tenancy: billing tables are keyed by `billing_account_id`, which is the first parameter of their repository functions. Workspace checks take `workspaceId` first and resolve the billing account from the workspace row (`01` §6, rule 1).

## 3. Entitlement key registry

The registry is one list in `@repo/contracts` (FND-16). A key outside it fails config validation (§8 case 17). The same key names are used in the config, the database and the API.

| Key                 | Kind                      | Scope                                    | Usage counted                                                                | Enforced by                                                                                                 |
| ------------------- | ------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `workspaces.max`    | limit                     | billing account (ASSUMED — confirm (A2)) | Workspaces with this `billing_account_id` and `status = active`              | `POST /api/workspaces` (FND-07), account-scoped helper (§5.2)                                               |
| `members.max`       | limit                     | workspace (ASSUMED — confirm (A2))       | Active memberships plus pending invitations (not accepted, not revoked) (A3) | DEFERRED (D-64). Planned: invitation create (FND-17). Accept re-checks active memberships only              |
| `channels.max`      | limit                     | workspace (ASSUMED — confirm (A2))       | Channels whose status is not `disconnected`                                  | DEFERRED (D-64). Planned: WhatsApp complete (META-09); Instagram callback (META-11). A refresh never counts |
| `quickReplies.max`  | limit                     | workspace (ASSUMED — confirm (A2))       | Quick-reply rows                                                             | DEFERRED (D-64). Planned: quick-reply create (API-07)                                                       |
| `products.max`      | limit                     | workspace (ASSUMED — confirm (A2))       | Non-archived products                                                        | DEFERRED (D-64). No enforcing task exists in `05` (gap, §11)                                                |
| `orders.max`        | limit, `period`, `anchor` | workspace (ASSUMED — confirm (A2))       | Orders created in the current period (EN-12, A18)                            | DEFERRED (D-64). No enforcing task exists in `05` (gap, §11)                                                |
| `inbox.enabled`     | feature                   | workspace                                | Not applicable                                                               | DEFERRED (D-64). Planned: `assertEntitled` on inbox write routes (§5.3)                                     |
| `channel.whatsapp`  | feature                   | workspace                                | Not applicable                                                               | DEFERRED (D-64). Planned: WhatsApp complete (META-09)                                                       |
| `channel.instagram` | feature                   | workspace                                | Not applicable                                                               | DEFERRED (D-64). Planned: Instagram callback (META-11)                                                      |

**P0 enforcement (D-64).** Only `workspaces.max` is enforced (`ENFORCED_LIMIT_KEYS`). `PLAN_CATALOGUE` holds values for `workspaces.max`, `members.max`, `products.max` and `orders.max`. `channels.max`, `quickReplies.max` and the three feature keys are registry keys with no catalogue value yet. The plan information screen shows only enforced keys (§7).

A limit value is an integer ≥ 0, or `null` meaning "not counted" (ASSUMED — confirm (A4)). `0` refuses every create. `period` and `anchor` apply only to `orders.max`. A `day`, `week`, `month` or `year` window starts at the anchor. `calendar` means the calendar period in the workspace timezone. `subscription` means the start of the current subscription (ASSUMED — confirm (A18)). `lifetime` counts all orders.

## 4. Schema

P0 scope (`ENT-01`, reduced by D-64): `billing_accounts` and `subscriptions`, plus one column on `workspaces`. Each table has RLS enabled and no client policy. Columns are snake_case here. The config and the API use camelCase. The `plans`, `plan_entitlements` and `entitlement_overrides` rows are DEFERRED. No `user_plan_assignments` table exists in this design (D-64).

| Table                              | Columns and constraints                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `billing_accounts`                 | `id uuid` pk. `owner_user_id uuid null` FK `users(id)` ON DELETE SET NULL (ASSUMED — confirm (A1); see §11 for the alternative). `status text` check (`active`, `suspended`). Timestamps. Partial unique `(owner_user_id)` where not null: one account per creator (EN-2). Created by `ensureBillingAccount` in the first workspace create, in the same transaction (§5.2).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `plans` (DEFERRED)                 | `id` pk. `code text` (from the config). `version integer` ≥ 1. `name text`. `is_default boolean`. `trial_days integer null` ≥ 1. `retired_at timestamptz null`. `created_at`. Unique `(code, version)`. Partial unique index on `is_default` where `is_default and retired_at is null` (one active default plan). Only `retired_at` may change after insert (EN-8).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `plan_entitlements` (DEFERRED)     | `plan_id` FK (ON DELETE RESTRICT). `key text` (registry). `limit_value integer null` ≥ 0. `enabled boolean null`. `period text null` check (`day`, `week`, `month`, `year`, `lifetime`), `orders.max` only. `anchor text null` check (`calendar`, `subscription`), `orders.max` only. Unique `(plan_id, key)`. Check: a limit row sets `limit_value`; a feature row sets `enabled`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `subscriptions`                    | `id uuid` pk. `billing_account_id uuid not null` FK `billing_accounts(id)`. `plan_code text not null` check (`basic`, `growth`, `pro`: the `PlanCode` values). `status text not null` check (`active`, `past_due`). `source text not null` check (`system`, `gateway`); `ensureBillingAccount` writes `system`. `provider_subscription_id text null`, unique where not null, set only by the gateway webhook (§6.3). `limits jsonb not null`: the snapshot of the plan's limits, copied from `PLAN_CATALOGUE` when the row is written (EN-8). `started_at timestamptz`. `current_period_end timestamptz null`. `ended_at timestamptz null` (null = current). `ended_reason text null` check (`replaced`, `canceled`, `expired`), with a check that it is null exactly when `ended_at` is null. Timestamps. Partial unique `(billing_account_id)` where `ended_at is null` (one current row). Rows are never deleted. |
| `entitlement_overrides` (DEFERRED) | `billing_account_id` FK. `workspace_id uuid null` FK `workspaces(id)`, added in the ENT-01 migration, after FND-05 has created `workspaces` (§11, A11). The service checks that the workspace belongs to the billing account. `key text` (registry). `limit_value integer null`. `enabled boolean null`. `reason text` with a maximum length (`<REASON_MAX_TBD>`, ASSUMED — confirm (A9)). `expires_at timestamptz not null` (ASSUMED — confirm (A9)). `set_by_user_id uuid null` FK `users(id)` ON DELETE SET NULL. `created_at`. Unique `(billing_account_id, workspace_id, key)` NULLS NOT DISTINCT. Removal deletes the row; the audit row keeps the record (§9).                                                                                                                                                                                                                                                |

**Billing account columns and rows, P0 (D-64).** The `workspaces` table gets `billing_account_id uuid not null`, an FK to `billing_accounts(id)`, and an index. Every workspace is billed to its creator's billing account (EN-2). Existing rows are covered by A22 only.

## 4a. Plan catalogue config (P0) and sync (DEFERRED)

- **Source.** `packages/contracts/src/plans.ts` (`@repo/contracts`, moved from `apps/api/src/modules/entitlements/plansCatalogue.ts` by D-64, which is removed by ENT-02). It exports `PLAN_CATALOGUE` (keyed by `PlanCode`), `DEFAULT_PLAN_CODE` (`basic`), `ENFORCED_LIMIT_KEYS` (`workspaces.max` only) and `PLAN_CURRENCY` (`INR`). It is the only catalogue source (Q-35). One config feeds the server snapshot (§4, `limits`) and the plan information and plan-and-usage screens (§7). `planLimitsSchema` (Zod) checks the limit values. There is no database copy of the catalogue in P0 (EN-8, EN-11).
- **Dev values.** Dummy values for `basic` (default), `growth` and `pro`, in proposed INR paise (`priceMinor`; `proposedPrice` is true for `pro`). `purchaseEnabled` is false on every plan, so no plan can be bought. Limits exist for `workspaces.max`, `members.max`, `products.max` and `orders.max` (per calendar month, A18). `channels.max`, `quickReplies.max` and the feature keys have no catalogue value yet (DEFERRED). They are not plan numbers. Real values come from Q-35b and are edited in the file. Tests use their own fixture values and never read the catalogue (`05` header). Production guard: A13. The trial plan is removed (D-64).
- **Shape.** Mirrors `PlanDefinition` in the file. Angle brackets name value types. The `limits` object is partial: it holds registry keys only.

```text
PLAN_CATALOGUE: Readonly<Record<PlanCode, PlanDefinition>>
  <code>:                                 # basic | growth | pro
    code: <PlanCode>
    name: <text>
    priceMinor: <integer ≥ 0>             # paise (PLAN_CURRENCY = INR)
    proposedPrice: <boolean>              # true until the price is confirmed
    purchaseEnabled: <boolean>            # false in P0: no purchase exists
    limits:
      workspaces.max: <integer ≥ 0 | null>
      members.max: <integer ≥ 0 | null>
      products.max: <integer ≥ 0 | null>
      orders.max: <integer ≥ 0 | null>    # per calendar month until A18 is built
```

- **Sync command (DEFERRED, D-64).** `pnpm --filter @repo/api plans:sync`. Not in P0. When built, a dry run is the default: it prints the planned changes and writes nothing. `--apply` writes them. `--move-subscribers <code>` moves each current subscription on an older version of `<code>` to its newest version, ending the old row (`ended_reason = replaced`) and inserting a new one in one transaction. No row is deleted (§4; ASSUMED — confirm (A12)). Without it, existing subscribers keep their snapshot.
- **Snapshot and write rules (P0).** When a subscription row is written, `limits` is copied from `PLAN_CATALOGUE[planCode].limits`. A later catalogue change applies to new rows only (EN-8). The plan version table, `retired` and `trialDays` are DEFERRED (D-64). Production use waits for Q-35b (A13).
- **Validation (P0).** The `PlanCode` enum is closed, so an unknown code cannot be typed. `planLimitsSchema` rejects a limit that is not an integer ≥ 0 or null. The startup checks of the earlier design (registry keys, `period` and `anchor`, one default plan, `trialDays`) are DEFERRED with ENT-07 (D-64).
- **Audit.** No audit row is written for catalogue changes, because `02` §1.5 has no plan action (A14).

## 5. Enforcement

### 5.1 Creation transaction and lock order

The lock order is **billing account → workspace**, everywhere. Every creating transaction runs these steps in one database transaction:

1. `ensureBillingAccount` for the creator, when the path needs it.
2. Lock the billing account row (`SELECT … FOR UPDATE`) when the check is per account (`workspaces.max`).
3. Lock the workspace row when the check is per workspace (`members.max`, `channels.max`, `quickReplies.max`, `products.max`, `orders.max`). This is the lock FND-17 already takes for the last-owner check (ASSUMED — confirm (A2)).
4. `assertEntitled` and the limit helper for the key: `assertWithinAccountLimit` for `workspaces.max`, `assertWithinLimit` for the others. Their counts run inside the same transaction.
5. Insert the row, then the audit row when the action has one (`02` §1.1).

Example, workspace create (FND-07, D-64): `ensureBillingAccount` (creates the account on the creator's first workspace; there is no sign-up hook, D-64) → lock the account row `FOR UPDATE` (no workspace row exists yet) → `assertWithinAccountLimit(workspaces.max)`, which reads the current subscription's `limits` snapshot → insert the workspace with `billing_account_id` and the creator's `owner` membership → audit `workspace.created`. The body has no `planCode`. Reads take no lock.

### 5.2 Resolver and helper contract

```text
P0 (ENT-02, reduced by D-64)
assertWithinAccountLimit(tx, billingAccountId, limitKey)   throws PlanLimitReachedError    workspaces.max only
countAccountUsage(tx, billingAccountId, limitKey) -> integer    workspaces.max only
ensureBillingAccount(tx, userId) -> billingAccountId

DEFERRED (D-64)
resolveEntitlements(db, workspaceId, now) -> EffectiveEntitlements
  status: suspended | active
  per key: { source: plan | override, limit | enabled, period?, anchor?, overrideExpiresAt? }
assertEntitled(tx, workspaceId, featureKey)    throws FeatureNotInPlanError
assertWithinLimit(tx, workspaceId, limitKey)   throws PlanLimitReachedError    workspace-scoped keys
countUsage(tx, workspaceId, limitKey) -> integer    one repository function per workspace-scoped key
```

Rules:

- **Resolution order (P0).** A suspended account (EN-10, A6) refuses the create, because `billing_accounts.status` is checked first. The plan is the `plan_code` of the one current subscription, and the limit is its `limits` snapshot. Overrides and trial steps are DEFERRED (D-64; A10).
- **As built (D-64).** `apps/api/src/modules/entitlements/utils.ts` holds `ensureBillingAccount`, `lockBillingAccount`, `getCurrentSubscription`, `getLimit` and `getWorkspaceLimit`. `createWorkspace` counts the account's active workspaces and returns `limit_reached` itself, so `assertWithinAccountLimit` and `countAccountUsage` stay the contract for a later extraction, not shipped names. A suspended account resolves to a limit of 0. There is no sign-up hook: in P0, `ensureBillingAccount` runs only in the workspace-create transaction (D-64).
- **`assertWithinAccountLimit` (P0).** A `null` limit passes. Otherwise the helper counts usage and throws when `current >= limit`, so `0` always throws. `assertWithinLimit` is DEFERRED with the other workspace-scoped keys.
- **`assertEntitled`.** DEFERRED (D-64). Throws when the effective feature is off.
- **`ensureBillingAccount` (P0).** Creates the account and a current `basic` subscription, with the Basic `limits` snapshot, when missing (A8). In P0 it runs only inside the `POST /api/workspaces` transaction, so the account, its subscription and the workspace commit or roll back together. There is no sign-up hook (D-64): Better Auth's `user.create.after` runs after its own transaction commits, so a billing failure could not roll back with the user, could leave a user with no account that nothing retries, and could block sign-in. A concurrent first call loses on the unique `owner_user_id` index, or on the current-row index for subscriptions, and re-reads.
- **Account-scoped limit (`workspaces.max`).** The check runs before a workspace exists, so `assertWithinAccountLimit` and `countAccountUsage` take `billingAccountId`. They count workspaces with that `billing_account_id` and `status = active`, under the account lock from §5.1. Workspace-scoped helpers handle every other key (DEFERRED). A `suspended` account refuses the create with `plan_limit_reached`, `limit: 0` (§5.4).
- **Materialising fallbacks (DEFERRED).** The resolver never writes. The fallback after a subscription ends without a replacement is written by the gateway PR (A23). There is no trial fallback (D-64).
- **Errors.** `PlanLimitReachedError` maps to 403 (§5.4). A missing `workspaces.max` in the snapshot, a `plan_code` outside `PlanCode`, or no current subscription is not a limit: the create fails closed with a typed internal error and writes nothing (A24).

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

**P0 (D-64).** Only the `POST /api/workspaces` gate is built. Every other gate in this table is DEFERRED with its task, and the feature-flag gates wait until `PLAN_CATALOGUE` has flag values.

### 5.4 Over-limit, downgrade, subscription end and suspension

| Event                                   | Effect                                                                                                                                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Downgrade, or override removed          | Nothing is deleted or hidden (EN-3). `current > limit` shows `overLimit: true` (§6.1). New creates over the limit fail with `plan_limit_reached`.                                                                                                                                      |
| Subscription ends without a replacement | Falls back to `DEFAULT_PLAN_CODE` (EN-9, A23). Written by the next locking write (§5.2). DEFERRED with the gateway PR; there are no trials (D-64). An admin replacement applies its chosen plan at once and never falls back (EN-9).                                                   |
| Suspension                              | Writes fail. Reads return 200. Existing channels stay connected (A6). A suspended account has no new error code (gap, §11). Helpers return the existing codes: `feature_not_in_plan` for features and `plan_limit_reached` with `limit: 0` for limits. Reactivation restores the plan. |

Error bodies follow the envelope in `01` §5.1. Both codes return HTTP 403 (`01` §5.3):

```text
{ "error": { "code": "plan_limit_reached", "message": "<text>", "fields": { "key": "<registry key>", "limit": <n>, "current": <n> } } }
{ "error": { "code": "feature_not_in_plan", "message": "<text>", "fields": { "key": "<registry key>" } } }
```

## 6. API

### 6.1 Member read (DEFERRED, D-64): `GET /api/workspaces/:workspaceId/plan`

- **Middleware.** `requireAuth`, `requireWorkspace`, then `requirePermission('plan.view')`. `plan.view` is held by every role (`08` §1.1). A non-member or unknown workspace returns 404 `workspace_not_found`. The response carries `Cache-Control: private, no-store` (`05` ENT-03).
- **`GET /api/workspaces` items** carry a `plan` summary: `{ code, name, status }` (A17). `trialEndsAt` is removed (D-64).
- **Response shape (sketch):**

```text
{
  "plan": { "code": "<PlanCode>", "name": "<string>" },
  "status": "active" | "past_due" | "suspended",
  "entitlements": [
    { "key": "<limit key>", "kind": "limit", "limit": <n> | null, "current": <n>, "overLimit": <boolean>,
      "period": "<period>" | null, "anchor": "<anchor>" | null,
      "source": "plan" | "override", "overrideExpiresAt": "<ISO-8601 UTC>" | null },
    { "key": "<feature key>", "kind": "feature", "enabled": <boolean>, "source": "plan" | "override" }
  ]
}
```

- `version` and `isDefault` return with the DEFERRED plan tables. `current` comes from `countUsage` (DEFERRED; `workspaces.max` uses `countAccountUsage`). The response has no prices and no other tenant's data.

### 6.2 Platform-admin routes (DEFERRED, D-64)

These routes sit in the existing admin module, which is mounted at `/api/auth/admin` in `apps/api/src/modules/auth/router.ts` (ASSUMED — confirm (A15)). The guard matches `createAdminRoutes`: a session with a verified email and `role = admin`, 401 without a session, 403 otherwise, and `Cache-Control: private, no-store`. Paths below are relative to `/api/auth/admin`.

| Method and path                                                    | Purpose                                                                                                                                                                                                                                        | Audit (§9)                      |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `GET /plans`                                                       | Read-only `PLAN_CATALOGUE` (no plan versions in P0).                                                                                                                                                                                           | none                            |
| `POST /billing-accounts/lookup`                                    | Body `{ ownerEmail }`. Returns the account summary. A user with no billing row yet shows `DEFAULT_PLAN_CODE` and is not a 404 (D-64). 404 `not_found` only when no user has that email. POST keeps the email out of URLs and logs (`01` §5.8). | none                            |
| `GET /billing-accounts/:billingAccountId`                          | Status, current subscription, subscription history, overrides and workspace count.                                                                                                                                                             | none                            |
| `POST /billing-accounts/:billingAccountId/subscription`            | Body `{ planCode }`. In one transaction, ends the current row (`replaced`) and inserts the new one with its limits snapshot. No trial (D-64). A `planCode` outside `PlanCode` returns 422 `validation_failed` (A16).                           | `billing.subscription_assigned` |
| `POST /billing-accounts/:billingAccountId/suspend`                 | Sets the account to `suspended`.                                                                                                                                                                                                               | `billing.account_suspended`     |
| `POST /billing-accounts/:billingAccountId/reactivate`              | Sets the account to `active`.                                                                                                                                                                                                                  | `billing.account_reactivated`   |
| `POST /billing-accounts/:billingAccountId/overrides`               | Body `{ key, workspaceId?, limitValue or enabled, reason, expiresAt }`. The workspace must belong to the account, or the route returns 404 `workspace_not_found` (A16).                                                                        | `billing.override_set`          |
| `DELETE /billing-accounts/:billingAccountId/overrides/:overrideId` | Deletes the override row.                                                                                                                                                                                                                      | `billing.override_removed`      |

No route creates or edits plans (EN-11). The admin screens are in §7.

### 6.3 Purchase (DEFERRED, gateway PR, D-64)

- **Route.** Not built in P0, so no plan can be bought yet. The gateway PR sets the path.
- **Authorization.** `requireAuth`, then `requireWorkspace` (membership is resolved on the server from the path and the session; client IDs are never trusted), then `requirePermission('plan.purchase')`. Only `owner` and `admin` hold it (`08` §1.1). A caller without it gets 403 `forbidden`; a non-member gets 404 `workspace_not_found`.
- **Scope.** A purchase changes the subscription of the workspace's billing account, so it applies to every workspace on that account (EN-2).
- **Writes.** A paid subscription is written only by the gateway webhook, after its signature is verified, and idempotently on the gateway event ID (a provider-event dedupe table, DEFERRED). The purchase route starts a gateway checkout and never writes a paid subscription. A plan code sent by a client never sets a paid plan.
- Razorpay is future work (`AGENTS.md` §6).

## 7. UI

- **Plan information screen (P0, read-only, D-64).** `(workspace)/settings/plan.tsx` (`04` §1 routes table). Renders `PLAN_CATALOGUE` from `@repo/contracts`: each plan's name, its proposed INR price and its enforced limits (`ENFORCED_LIMIT_KEYS`: `workspaces.max` only in P0). It offers no selection, no upgrade and no payment (Q-40), and it sends nothing. It does not mark the workspace's current plan or show usage, because those need `GET …/plan` (DEFERRED). No server call or permission check is needed for this view (ASSUMED — confirm). A user with no billing row yet (no workspace created) needs no row for this screen, which reads only `PLAN_CATALOGUE`, and nothing is written (D-64).
- **Plan-and-usage screen (DEFERRED, ENT-03 and ENT-05).** The current plan, live usage and the over-limit banner come from `GET …/plan`, which is DEFERRED. The screen is gated by `plan.view`, which every role holds (`08` §1.1). An over-limit banner shows when a limit has `overLimit`. There is no upgrade action in P0 (Q-40). The app never offers a plan choice, at first workspace creation or at any other time (D-64).
- **`usePlanLimit(key)`** (DEFERRED, ENT-05). Returns `{ allowed, limit, current, reason }` from the plan query. Create controls are disabled with the reason when `current >= limit` or the feature is off. The server still decides. A `plan_limit_reached` or `feature_not_in_plan` response shows the same prompt. The plan query is refetched after create, invite and connect (`05` ENT-05). Its key follows the `[module, resource, workspaceId]` convention in `05` UI-01 (A21).
- **Admin screens** (DEFERRED), `admin/plans` and `admin/accounts` (`04` §1 routes table; ENT-06). Read-only plan list, account lookup by owner email, assign plan (no trial, D-64), overrides with reason and expiry, suspend and reactivate. The client admin guard is a convenience only. §6.2 decides.

## 8. Test cases

Each line is a real-Postgres or RNTL case as named in `05`. Numbering is reconstructed from the case labels in `05` (A19). **Status (D-64).** P0 runs cases 2, 3, 5, 6, 8 and 21 (its P0 part), plus the cases listed after the table. Cases 10 and 14 are removed (no trials). The rest are DEFERRED with their task.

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
| 10  | REMOVED (D-64): no trial exists in P0.                                                                                                                                                                        | ENT-04                    |
| 11  | DEFERRED (D-64): a retired plan version cannot be newly assigned.                                                                                                                                             | ENT-04                    |
| 12  | Override expiry and scope: an expired override is ignored, and a workspace override does not apply to another workspace of the account.                                                                       | ENT-02 (overrides)        |
| 13  | A feature flag that is off returns `feature_not_in_plan` with `fields.key` on a write route, and no row is written. The same route's read returns 200.                                                        | FND-06, META-09           |
| 14  | REMOVED as a trial case (D-64). The subscription-end fallback is A23, DEFERRED with the gateway PR.                                                                                                           | EN-9, EN-13               |
| 15  | Suspended account: writes are refused, reads return 200, and reactivation restores the plan.                                                                                                                  | ENT-02 (suspended)        |
| 16  | Plan read: `current` equals the live count, a non-member gets 404 `workspace_not_found`, and the response is `Cache-Control: private, no-store`.                                                              | ENT-03                    |
| 17  | DEFERRED (D-64): config validation rejects, at startup, a key outside the registry, an invalid `period` or `anchor`, and zero or two default plans. The trial check is removed.                               | ENT-07                    |
| 18  | Sync: a dry run writes nothing, an `--apply` re-run writes nothing, and a retired version is assignable only to existing subscribers.                                                                         | ENT-07                    |
| 19  | Counting rules: a refresh of a connected channel does not count, disconnect frees a `channels.max` slot, reconnect counts, invitations count toward `members.max`, and accept counts only active memberships. | META-09, META-11, FND-17  |
| 20  | Every admin write creates one `audit_events` row with `workspace_id` null, and only ids and keys in its metadata.                                                                                             | ENT-04                    |
| 21  | Constraints (P0): one current subscription per account, and one owner account per creator. `(code, version)`, one default plan and override uniqueness are DEFERRED with their tables.                        | ENT-01                    |

**Cases added by D-64 (P0).** Each runs on real Postgres and mocks the gateway, which P0 does not have.

22. First workspace create: it makes exactly one `billing_accounts` row and one current `basic` subscription with the Basic `workspaces.max` snapshot, in the same transaction as the workspace. A rollback of the workspace leaves no billing rows.
23. A user with no billing account (one who has created no workspace yet) gets one inside the workspace-create transaction, and the create succeeds.
24. A `planCode` in the body of `POST /api/workspaces` does not change the subscription. The body has no such field, so the plan stays `basic`.
25. Basic allows one workspace per billing account: the second create fails with `plan_limit_reached`, `limit: 1`, `current: 1`.
26. Fail closed: a current subscription whose `limits` lacks `workspaces.max`, or whose `plan_code` is outside `PlanCode`, makes `POST /api/workspaces` fail with the typed internal error (A24) and writes no workspace row.
27. A `suspended` billing account refuses `POST /api/workspaces` with `plan_limit_reached`, `limit: 0`. Reads are unaffected. The test sets the status in SQL, because the admin route is DEFERRED.

## 9. Audit

The five `billing.*` actions below are DEFERRED with the admin routes, so none is written in P0 (D-64). When they are built, only the actions listed in `02` §1.5 are used. Every row has `workspace_id` null, `actor_user_id` set to the admin, and metadata limited to ids and keys (`02` §1.5).

| Action                          | `target_type`          | `target_id`        | Metadata keys                               |
| ------------------------------- | ---------------------- | ------------------ | ------------------------------------------- |
| `billing.subscription_assigned` | `billing_account`      | billing account id | `planCode`, `subscriptionId`                |
| `billing.account_suspended`     | `billing_account`      | billing account id | none                                        |
| `billing.account_reactivated`   | `billing_account`      | billing account id | none                                        |
| `billing.override_set`          | `entitlement_override` | override id        | `key`, `workspaceId` (or null), `expiresAt` |
| `billing.override_removed`      | `entitlement_override` | override id        | `key`                                       |

Not audited (A14): the plan sync, and the automatic expiry fallback (A23). The override `reason` is stored on the override row and is not copied into the audit metadata (A9).

## 10. Cited by

Every explicit citation of `07` in the other unified-inbox docs, with the `07` section or rule that satisfies it.

| #   | Citing location                         | Citation                                                                      | Satisfied by             |
| --- | --------------------------------------- | ----------------------------------------------------------------------------- | ------------------------ |
| 1   | `01` §1 DEC-12                          | Full design in `07`                                                           | §1, §2, §3, §5           |
| 2   | `01` §5.1 Roles bullet                  | Platform admins manage manual assignment and suspension only (`07`)           | EN-4, EN-6, §6.2         |
| 3   | `01` §5.2 routes, plan row              | `GET …/plan` (`07` §6)                                                        | §6.1                     |
| 4   | `01` §5.2 routes, plan row              | Platform-admin plan routes in `07` §6                                         | §6.2                     |
| 5   | `01` §5.3 error codes                   | `plan_limit_reached` (`07`)                                                   | §5.2, §5.4               |
| 6   | `01` §5.3 error codes                   | `feature_not_in_plan` (`07`)                                                  | §5.2, §5.4               |
| 7   | `02` §1.1 `workspaces`                  | `billing_account_id` (`07` §4)                                                | §4                       |
| 8   | `02` §1.1 Create                        | `workspaces.max` (`07`)                                                       | §3, §5.1                 |
| 9   | `02` §1.1 Platform admin                | Manual assignment and suspension (`07` §6.2, DEFERRED)                        | EN-4, §6.2               |
| 10  | `02` Q-DB-15                            | Billing-account ownership reference (`07` §4)                                 | §4 (`owner_user_id`), A1 |
| 11  | `02` Q-DB-20                            | Manual assignment and suspension only (`07`)                                  | EN-4, EN-6, §6.2         |
| 12  | `04` §1 routes, `settings/plan.tsx` row | PlanScreen (`07` §7)                                                          | §7                       |
| 13  | `04` §1 routes, `admin/plans` row       | Admin screens (`07` §7; ENT-06)                                               | §7                       |
| 14  | `05` Phase 1 (ENT) header               | Spec file; dummy dev values in `PLAN_CATALOGUE`, tests use their own fixtures | Whole file; §4a          |
| 15  | `05` ENT-01                             | Spec `07` §4                                                                  | §4                       |
| 16  | `05` ENT-02                             | Spec `07` §3, §5.1, §5.2                                                      | §3, §5.1, §5.2           |
| 17  | `05` ENT-02 tests                       | `07` §8 cases 2, 3, 5, 6, 7, 12, 15                                           | §8                       |
| 18  | `05` ENT-03                             | Plan read `07` §6                                                             | §6.1                     |
| 19  | `05` ENT-03 tests                       | Over-limit after downgrade (case 9)                                           | §8 case 9                |
| 20  | `05` ENT-04                             | Admin routes `07` §6                                                          | §6.2                     |
| 21  | `05` ENT-04                             | No routes that create or edit plans (EN-11)                                   | EN-11, §4a, §6.2         |
| 22  | `05` ENT-07                             | Spec `07` §4a                                                                 | §4a                      |
| 23  | `05` ENT-07 tests                       | `07` §8 cases 17 and 18                                                       | §8                       |
| 24  | `05` ENT-01                             | `workspaces.billing_account_id` and overrides FK (`07` §4)                    | §4                       |
| 25  | `05` FND-06                             | `feature_not_in_plan` (`07` §5.3)                                             | §5.3                     |
| 26  | `05` FND-07                             | `assertWithinAccountLimit(workspaces.max)` (`07` §5.1)                        | §5.1                     |
| 27  | `05` FND-16                             | Key registry `07` §3                                                          | §3                       |
| 28  | `05` FND-17                             | `members.max` (`07` §5.3)                                                     | §5.3                     |
| 29  | `05` META-09                            | Channel limits (`07` §5.3)                                                    | §5.3                     |
| 30  | `06` Q-34                               | New `07-plans-and-entitlements.md`                                            | Whole file; §1           |
| 31  | `06` Q-35                               | `07` §4a, `PLAN_CATALOGUE` in `@repo/contracts`                               | §4a                      |
| 32  | `06` Q-35b                              | Dummy dev values in `PLAN_CATALOGUE` (`07` §4a)                               | §4a, A13                 |
| 33  | `06` Q-36                               | `07` EN-12 and §3                                                             | EN-12, §3                |
| 34  | `06` Q-37                               | `07` EN-9                                                                     | EN-9, §5.4               |
| 35  | `06` Q-38                               | `07` EN-13 and §4a (trial part superseded by D-64)                            | EN-13, §4a               |
| 36  | `01` §5.1 status rules                  | Plan codes and the plan flag (`07`)                                           | §5.3, A5                 |
| 37  | `03` D4a                                | `plan_limit_reached`, `feature_not_in_plan` (`07`)                            | §5.3, §5.4               |
| 38  | `05` FND-06 entitlements                | Plan flag on inbox writes; reads not gated (`07` A5)                          | §5.3, A5                 |
| 39  | `06` Q-47                               | Membership 404, plan flag 403 on writes (`07` A5)                             | §5.3, A5                 |
| 40  | `08` §1.1 `plan.purchase` row           | Owner and admin only; purchase DEFERRED (`07` §6.3)                           | §6.3                     |
| 41  | `08` §2 case 8                          | Purchase route 403 for moderator and agent, 404 for non-member (`07` §6.3)    | §6.3                     |
| 42  | `06` Q-57                               | Subscription-end fallback (`07` EN-9, A23)                                    | EN-9, A23                |
| 43  | `02` §1.1 Create                        | `workspaces.max` from the billing account (`07` §4, §5.1)                     | §4, §5.1                 |
| 44  | `05` ENT-02 tests                       | First-workspace billing creation, planCode ignored, limit cases (`07` §8)     | §8 cases 22–27           |
| 45  | `05` FND-07 tests                       | Same cases as ENT-02 (`07` §8)                                                | §8 cases 22–27           |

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
- **A7. Superseded by D-64.** There are no trials. The fallback after a subscription ends without a replacement is A23.
- **A8.** `ensureBillingAccount` assigns `DEFAULT_PLAN_CODE` (`basic`) as a current subscription, with its limits snapshot, and writes `source = system`. In P0, workspace creation is its only caller; there is no sign-up hook (D-64). There is no trial.
- **A9.** An override always has an `expiresAt`, so there are no permanent overrides. Its `reason` has a maximum length (`<REASON_MAX_TBD>`, to be set). Removal deletes the row.
- **A10.** An override can raise or lower a value. The workspace-scoped override takes precedence over the account-wide one.
- **A11. Resolved.** FND-05 creates `workspaces` before ENT-01 (`05` appendix). The `workspace_id` FK on overrides, and `workspaces.billing_account_id`, are therefore added in the ENT-01 migration.
- **A12.** Sync semantics (DEFERRED, D-64): a value change makes version `n+1`, `retired: true` sets `retired_at`, and `--move-subscribers <code>` moves current subscriptions on older versions of that code to the newest version by ending the old row and inserting a new one (§4a).
- **A13.** Dev values: `PLAN_CATALOGUE` carries dummy codes and numbers so that local development and tests can run. Production is gated instead: no production release with these values until Q-35b supplies real values (`06`). This is a release check, not a code check. The sync that would write them to a database is DEFERRED (D-64).
- **A14.** No audit row is written for `plans:sync`, for the automatic fallback (A23), or for the billing account created at the first workspace create (ASSUMED, D-64), because `02` §1.5 defines no action for them.
- **A15.** The admin routes mount at `/api/auth/admin`, the existing admin module (`apps/api/src/modules/auth/router.ts`). The route names in §6.2 are proposals.
- **A16.** Admin errors (DEFERRED with the admin routes, D-64) reuse existing codes: `validation_failed` (422) for a retired version, `workspace_not_found` (404) for a workspace outside the account, and `not_found` (404) for an unknown account.
- **A17.** The `status` values in §6.1 and the `plan` summary on `GET /api/workspaces` are the shapes I chose. They are not from the docs.
- **A18.** `orders.max` anchors: `calendar` is the calendar period in the workspace timezone, and `subscription` is the start of the current subscription. Until the orders task adds `period` and `anchor` to `PLAN_CATALOGUE`, `orders.max` means orders per calendar month (D-64).
- **A19.** The §8 case numbers are reconstructed from the labels in `05` (ENT-02 names seven numbers under five labels, and ENT-03 and ENT-07 name cases 9, 17 and 18). Unlabelled cases were assigned to fit.
- **A20.** Q-35b lists "WhatsApp/Instagram" among the plan numbers. This file treats them as on/off feature flags. If the numbers are per-provider channel caps, add `channels.whatsapp.max` and `channels.instagram.max` to the registry.
- **A21.** The plan query key `[module, resource, workspaceId]` follows `05` and is not yet confirmed in the repo. The catalogue path is `packages/contracts/src/plans.ts` (D-64; camelCase per `AGENTS.md` §3). It replaces `apps/api/src/modules/entitlements/plansCatalogue.ts` and the earlier name `plans.config.ts`.
- **A22.** Migration back-fill (ASSUMED — confirm). `0012_billing_accounts_and_subscriptions.sql` adds `workspaces.billing_account_id` nullable, back-fills every existing workspace, then sets it `not null`. The back-fill gives each workspace its earliest owner's billing account (created if missing) with a current `basic` subscription whose limits are the Basic snapshot as of the migration, and gives an ownerless workspace its own account with no owner. Several legacy workspaces of one owner land on one Basic account and may exceed `workspaces.max`; they are kept and only block new creates (EN-3). No plan history is back-filled. The step has not been run against Postgres yet (the real-Postgres tests need a loopback database), so confirm it on a scratch database before any shared one. `05` ENT-01 assumed an empty table, which D-64 supersedes.
- **A23.** Subscription-end fallback (ASSUMED — confirm; `06` Q-57). A current subscription that ends without a replacement (`canceled` or `expired`) is followed, in the same transaction, by a `basic` subscription with the Basic snapshot. Nothing is deleted (EN-9). The gateway PR that writes these rows is DEFERRED, so the rule has no runtime effect in P0.
- **A24.** Fail-closed error (ASSUMED — confirm). A missing `workspaces.max` in the snapshot, a `plan_code` outside `PlanCode`, or no current subscription makes `POST /api/workspaces` fail with a typed internal error. It is not a 403 limit error and not a silent default. The HTTP status is 500. If the code is user-visible, add it to `01` §5.3.

Gaps (not assumptions, to resolve in other tasks):

- `products.max` and `orders.max` have no enforcing task in `05`.
- Suspension has no dedicated error code. A `billing_suspended` code would change `01` §5.3.
- Plan sync and automatic fallbacks have no audit action in `02` §1.5.
