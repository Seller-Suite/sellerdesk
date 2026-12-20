# 05 — Implementation tasks (one task at a time)

> Status: PLAN. Nothing implemented. Read `01` first; each task points to the section of `01`–`04` that specifies it.
> **How to use:** give the agent one task ID at a time ("do FND-05"). The agent reads the task, the referenced sections and the affected code, does only that task, runs the checks, and reports. Tick the box when merged.

## 0. Working agreement (applies to every task)

1. **One task = one branch = one reviewable change.** Do not start the next task in the same change. If a task turns out larger than one session, stop and split it.
2. **Read before writing.** Open the files named in the task and the referenced doc sections; follow existing patterns (module layout, error handler, Zod usage, tests mirroring `src/` under `__tests__/`). camelCase files; constants/types/helpers in `constants.ts`/`types.ts`/`utils.ts` at the narrowest folder; a 1–2 line comment on every function added or changed (AGENTS.md).
3. **Tests first for rules, tests alongside for plumbing.** Pure rules (`02` §2) are written test-first from the catalogue in `02` §4. Every tenant query gets a cross-tenant test. Bug fix = regression test.
4. **Checks before handing back:** `pnpm lint`, `pnpm typecheck`, and the focused tests (`pnpm --filter @repo/<pkg> test`). Run `pnpm check` before closing a milestone. Report exactly what ran and what did not.
5. **Migrations:** generate with `pnpm db:generate`, review the SQL, never hand-edit generated files, no destructive migration without explicit approval. Custom SQL only via `drizzle-kit generate --custom` and only where `02` says (extensions, triggers).
6. **Dependencies:** add one only when necessary; before adding, check maintenance, release activity and advisories, and say why existing deps or a small implementation will not do (AGENTS.md). The lockfile must stay consistent with `pnpm install --frozen-lockfile`.
7. **Env names** are added to `turbo.json` `globalEnv`, `.env.example` and the zod env schema together (`FND-02`). Values never go in code, docs or commits.
8. **Security defaults:** tenant id first in every repository signature; no content/PII in logs; secrets only via the secret box; webhooks verified on raw bytes; no automatic re-send of an ambiguous send.
9. **Stop and ask** when a task hits an open question (`06`) that has no default or when a default turns out wrong; do not guess a product rule.
10. **Do not** add features not in the task, commented-out code, or alternate implementations.
11. **Live Meta gate (Q-2).** There is no public HTTPS URL for the API yet, so nothing that needs Meta to reach us can be verified live. Build webhook, parser, drain, send and connect code against recorded or synthetic payload fixtures and Graph mocks, and mark each live check "pending Q-2" in the task report. SP-01…SP-04 and every "live" done-criterion wait for a URL. Do not suggest or set up tunnelling tools.

**Sizes:** S ≈ half a day · M ≈ 1–2 days · L ≈ 3–5 days (one focused engineer, including tests). Estimates only.

**Milestones**

| M    | Name                        | Exit criteria                                                                                                                                                            | Tasks                                                                                             |
| ---- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| M0   | Ground + spikes             | AGENTS.md aligned; baseline green; Meta app in development mode; SP-05 recorded (SP-01…04 wait for a public URL, Q-2)                                                    | T-_, SP-_                                                                                         |
| M1   | Foundations + plans + roles | Authenticated workspace-scoped API; the `workspaces.max` limit enforced (other plan limits DEFERRED, D-64); shell + tokens + primitives; test harness with real Postgres | FND-* (incl. FND-19; FND-05 before ENT-01), ENT-01 and ENT-02 (reduced, D-64); ENT-03…07 DEFERRED |
| M2   | Data + rules                | All tables migrated; projection rules proven by the catalogue; cross-tenant tests green                                                                                  | DB-_, PRJ-_                                                                                       |
| M3   | Read-only inbox             | Real list/thread/counts from seeded or webhook-ingested data in the app; WhatsApp inbound working                                                                        | API-01…03, 05, 07, META-01…05, UI-01…03, 06                                                       |
| M4   | Send + connect              | WhatsApp send/receive end to end, templates, media; connect flows; customer panel                                                                                        | API-04, 06, 08, META-06…10, UI-04, 05, 07…09                                                      |
| M5   | Instagram + hardening       | Instagram inbound/outbound/token refresh; observability, security review, perf, runbooks                                                                                 | META-11…14, REL-*                                                                                 |
| M6   | Launch                      | Live Meta app; kill switch proven                                                                                                                                        | REL-07                                                                                            |
| Post | Post-launch                 | Post-launch only; not a release gate. History sync needs the META-09 decision gate (Q-45)                                                                                 | IMP-01…03, MSG-01…02                                                                              |

**Critical path:** T-004 (Meta program, external lead time) ∥ FND-05 → DB-03 → PRJ-03 → META-02/03/04 → API-02/03 → UI-02/03. Parallel branch: FND-05 → ENT-01 → ENT-02 → FND-07, and FND-06 after FND-19 (it has no entitlement dependency after D-64), which must land before API-02/03. Frontend work (FND-09…14, UI-01) can run in parallel with DB/PRJ once `FND-16` exists. Instagram (META-11…14) does not block WhatsApp.

---

## Phase 0 — Ground rules, decisions and spikes

### T-001 — Align AGENTS.md with the native decision `S` · approved by the user (Q-7)

- **Goal:** AGENTS.md currently names Chatwoot as the inbox engine (stack list, §7 inbox rules, open questions). Update it to: native Meta integration, Chatwoot as reference only; fix the stale facts found in review (Expo path is `apps/expo/src/app/`, NativeWind (not Unistyles), pnpm/Node with Bun for API dev/start only).
- **Do:** edit only the contradicting lines; keep rules that still apply (four filters, divider handle, window enforced server-side, private notes, no fake presence). Remove "Chatwoot only through a provider adapter" in favour of "Meta only through the `integrations/metaNative` adapter behind the `InboxProvider` port".
- **Done when:** diff reviewed by the user; no other behaviour rules changed.

### T-002 — Third-party notice scaffolding `S` · only if Chatwoot code will be adapted

- **Goal:** If any Chatwoot file is translated (not just used as a behavioural reference), add `THIRD_PARTY_NOTICES.md` and the header template (Chatwoot copyright + MIT permission text, source path and commit). Re-writing from behaviour needs no notice. Never use anything under `enterprise/`.
- **Done when:** file and header template exist, or the team records "no code adapted, reference only" (then skip). Counsel confirms (Q-12).

### T-003 — Baseline verification `S`

- **Do:** `pnpm install --frozen-lockfile`, then `pnpm check`. Record failures. Check `apps/expo/.maestro/smoke.yml` (stale "Hello, world"), template residue in `app.config.ts` (`APP_SCHEME`, bundle id), and the `SECURITY.md` audit-exception deadline that has passed.
- **Done when:** a short list of baseline failures (if any) is written in the PR description and each is fixed or ticketed. Nothing else changed.

### T-004 — Start the Meta program (human, week one) `external` · owner: the user (Q-33)

- **Do:** PP-1…PP-8 from `03` §A: Meta app, Business Verification, App Review, privacy/ToS/data-deletion pages, Embedded Signup + configuration id, test users/WABA/numbers, named owners. Measure lead times for PP-2 and PP-3 and record them in `06`. Current state (Q-8): the user has developer permissions on the Meta app only; Business Verification, App Review and Embedded Signup (Tech Provider) are not started and have no named owner. Development mode allows only app roles and a small set of test recipients, so P0 is built and tested in that mode; going live with real customers needs PP-2/PP-3.
- **Done when:** owners assigned; app in development mode with WhatsApp + Instagram products; lead-time estimates recorded.

### SP-01 — Webhook and signature capture `M` · needs T-004 (dev app) and a public HTTPS URL for the API (Q-2: none for now, so this spike is deferred; rule 11)

- **Goal:** Close G1–G4, G24, G31 in `03`: real payloads for WhatsApp and Instagram; signature header/scheme and whether it covers the exact raw body; batching of entries/messages/statuses; retry behaviour on non-200; max payload size; the field that carries Instagram read/postback events; the GET handshake `hub.mode`.
- **Do:** deploy a throwaway receiver (log only headers and a salted hash of the body, never store content); send test messages; force a 500 and observe retries; test the Instagram signing secret (same app secret as WhatsApp or separate).
- **Done when:** sanitised payload fixtures committed under `apps/api/__tests__/fixtures/meta/`; answers recorded in `03` (§G) and Q-META-1/2 closed.

### SP-02 — WhatsApp send, templates, media `M` · outbound calls need only the dev app token, so it can run without a public URL

- **Goal:** G7, G11, G13–G17, G23, G27, G29: window length and anchor, error codes for closed window/bad params, template status set and paging, media size/MIME limits and URL expiry, whether a client idempotency key or `biz_opaque_callback_data` echo exists, rate-limit headers.
- **Done when:** results recorded in `03`; fixtures for error responses committed; Q-META-5/12 updated.

### SP-03 — Instagram OAuth, token, send, media URL `M` · deferred until a public HTTPS callback URL exists (Q-2)

- **Goal:** G8–G10, G12, G26, G28, G30: token lifetime/refresh endpoints, header auth, profile fields/permissions, read-event meaning, and the **critical** question: can Meta fetch outbound media from a short-lived signed URL (Q-META-3)?
- **Done when:** recorded; Instagram outbound attachments are either enabled by evidence or disabled in P0.

### SP-04 — Embedded Signup on web and native `M` · deferred until a public HTTPS URL exists (Q-2)

- **Goal:** G18/G19: exact `FB.login` options, `redirect_uri` requirement on code exchange, whether the Embedded Signup popup works in the system browser on iOS, Android and desktop web, and the `WA_EMBEDDED_SIGNUP` event shape and ordering. Verify the connect handoff of `04` §5.9 (DEC-G) on web and native; it is decided and is not re-decided here.
- **Done when:** on web, iOS and Android, a real signup started from the SellerDesk setup page reaches `completed`, and the app shows Connected only after the attempt status reads `completed`. A dismissed dialog and a Meta error each end the attempt in the state `04` §5.9 defines (`cancelled` or `failed`). The return link is checked to carry only `attemptId` and `workspaceId`, with no code, token or ticket. Results are recorded in `04` §5.9. Q-FE-14 (`06`) closes only when TA-16, M-09 and the manual web pass also pass (`04` §12).

### SP-05 — Database role and CI Postgres `S`

- **Goal:** Is the API's `DATABASE_URL` role the table owner / `BYPASSRLS`? (Do not read `.env`; test with a throwaway connection or ask the platform owner.) Can CI run a real Postgres as a plain service container (no Supabase)?
- **Done when:** answer in `02` §0; `FND-03` approach chosen.

### SP-09 — Hono raw-body signature check `S`

- **Do:** unit-test that the receiver can verify an HMAC over the exact bytes using Hono's raw body (`c.req.arrayBuffer()` once, before any JSON parse) with a known synthetic signature vector until SP-01 provides a captured vector.
- **Done when:** a test proving verification passes for the vector and fails after a one-byte change. Repeat both assertions with the captured SP-01 vector once available.

---

## Execution order within M1

M1 tasks sit in two blocks, Phase 1 (ENT) and Phase 1 (FND). The blocks are kept by ID family, so page order is not execution order. Work the tasks in the order below; each task's own block gives its full spec and tests.

1. **FND-01, FND-02, FND-16** (any order), **FND-04** after FND-02, and **FND-03** after SP-05 (M0). FND-03 comes before FND-05 because the FND-05 and ENT-01 tests run on real Postgres.
2. **FND-05** workspaces and members schema.
3. **FND-19** roles and permissions registry; must land before FND-06.
4. **ENT-01** billing schema, reduced by D-64: `billing_accounts`, `subscriptions` and `workspaces.billing_account_id`. It needs FND-05. The overrides table is DEFERRED.
5. **ENT-02** reduced by D-64: `PLAN_CATALOGUE` in `@repo/contracts`, `ensureBillingAccount` and `assertWithinAccountLimit` (`workspaces.max`). The resolver and the other helpers are DEFERRED.
6. **FND-06** `requireAuth` and `requireWorkspace` (needs FND-19; no entitlement dependency, D-64).
7. **FND-07** workspaces API (needs FND-06, ENT-01 and ENT-02).
8. **ENT-03**, **ENT-04** and **ENT-07** are DEFERRED (D-64). Their order no longer applies.
9. **FND-08** api-client (after FND-07).
10. **FND-09, FND-10, FND-11, FND-12** theme and primitives. They have no backend dependency, so they can go at any point before step 11. FND-09 waits for the user's token set (D-63).
11. **FND-14** query client policy (the FND-13 tests need it), then **FND-13** shell and workspace context (needs FND-07, FND-08, FND-14).
12. **FND-15** lint boundaries and architecture tests. No dependency; any point.
13. **FND-17** invitations, members and settings (needs FND-07; the `members.max` check is DEFERRED, D-64).
14. **FND-18** onboarding and members screens (needs FND-17 and FND-13).
15. **ENT-05** (app plan context and usage) and **ENT-06** (admin screens) are DEFERRED (D-64). The read-only plan information screen (`07` §7) is P0 and is not in ENT-05; its PR slot is undecided.

---

## Phase 1 (ENT) — Plans and entitlements

Spec: `07-plans-and-entitlements.md`. Run these tasks in the position given under "Execution order within M1", interleaved with Phase 1 (FND). The plan values (numbers per plan) come from `06` Q-35b. Until then `PLAN_CATALOGUE` in `@repo/contracts` carries dummy dev values, and production must not use them. D-64 reduces ENT-01 and ENT-02 to the P0 slice and defers ENT-03 to ENT-07; each block says so. The read-only plan information screen (`07` §7) is P0 but has no task block yet, so its PR slot is undecided; ENT-05 covers only the plan-and-usage part. Tests use their own fixtures and never read the catalogue.

### ENT-01 — Billing and plan schema `M` · after FND-05

- **Spec (reduced by D-64):** `07` §4. Tables `billing_accounts` and `subscriptions`, and the column `workspaces.billing_account_id`; RLS enabled, no client policy; partial unique indexes (`billing_accounts.owner_user_id` where not null; one current subscription per account); check constraints on `plan_code`, `status`, `source`, `ended_reason`, `currency` (`INR` or `USD`, on both tables) and `price_minor` (at least 0), per `07` A25. DEFERRED: `plans`, `plan_entitlements` and `entitlement_overrides`, with their `nullsNotDistinct` index.
- **Do:** Drizzle schema, export from the index, `pnpm db:generate`, review SQL. No raw SQL beyond what the generator emits, except the hand-written back-fill `DO` block in migration 0012, which `07` A22 (D-64) records as the one exception and which is reviewed as hand-written SQL. Add `workspaces.billing_account_id` (`not null`, FK → `billing_accounts`, index) in this migration, after FND-05 has created `workspaces`. Existing dev rows, if any, take only the safe default in `07` A22. The uncommitted `user_plan_assignments` table and its `0012` migration are dropped from the design and must not ship (D-64).
- **Tests (real Postgres):** one current subscription per account; one owner account per creator; `ended_reason` is set exactly when `ended_at` is set; no repository function deletes a subscription row (`07` §8 case 21, P0 part); the currency and price CHECK constraints (`07` §8 case 30).

### ENT-02 — Registry, resolver and enforcement helpers `M`

- **Spec (reduced by D-64):** `07` §3, §5.1, §5.2 (P0 part).
- **Do:** `PlanCode`, `PLAN_CATALOGUE`, `DEFAULT_PLAN_CODE`, `ENFORCED_LIMIT_KEYS`, `BILLING_CURRENCIES` and `getBillingCurrency` in `@repo/contracts` (`packages/contracts/src/plans.ts`), with `planLimitsSchema`; remove `apps/api/src/modules/entitlements/plansCatalogue.ts`. In `apps/api/src/modules/entitlements/`: `ensureBillingAccount(tx, userId, currency)` (creates the account in the currency from `getBillingCurrency`, `07` A25, and a current `basic` subscription with its limits snapshot and price 0 when missing); `assertWithinAccountLimit(tx, billingAccountId, 'workspaces.max')` and `countAccountUsage` (active workspaces by `billing_account_id`; a suspended account is refused); `PlanLimitReachedError` mapped to 403 `plan_limit_reached`; a typed internal error for a missing key, an unknown `plan_code` or no current subscription (A24). DEFERRED: `resolveEntitlements`, `assertEntitled` and `FeatureNotInPlanError`, `assertWithinLimit`, the per-key usage counters, and overrides.
- **Tests (real Postgres):** `07` §8 cases 2, 3, 5, 6 and 22 to 29 (parallel creates, lock order, null and 0 limits, first-workspace billing creation, per-account count, fail closed, suspended, the currency mapping and the account currency lock; case 28 is a unit test in `@repo/contracts`). Overrides (cases 7 and 12) are DEFERRED.

### ENT-03 — Plan read API `S`

- **Status (D-64): DEFERRED.** Not built in P0.

- **Do:** `GET /api/workspaces/:workspaceId/plan` and `plan` on `GET /api/workspaces` items (`07` §6). `Cache-Control: private, no-store`.
- **Tests:** usage numbers match live counts; non-member 404; over-limit flag after a downgrade (case 9).

### ENT-04 — Admin account, subscription and override API `M`

- **Status (D-64): DEFERRED.** Not built in P0.

- **Do:** the admin routes of `07` §6 in the existing admin module style (admin guard, verified email): read-only catalogue, account lookup by owner email, assign subscription by plan code (ends the old subscription and inserts a new one in one transaction; no trial, D-64), suspend/reactivate, overrides with reason and expiry; one `audit_events` row per write (ids and keys only). There are no routes that create or edit plans (EN-11).
- **Tests:** non-admin 403; subscription history kept; two current subscriptions impossible; audit rows written; an unknown plan code is refused (no trial or retired version in P0, D-64).

### ENT-07 — Plan catalogue config and sync script `M` · needs ENT-01

- **Status (D-64): DEFERRED.** The catalogue moves to ENT-02 (`@repo/contracts`). The sync and the startup checks are not built in P0.

- **Spec:** `07` §4a. The catalogue now lives in `@repo/contracts` (`PLAN_CATALOGUE`, D-64; ENT-02). This task's remaining scope is `pnpm --filter @repo/api plans:sync` (dry run by default, `--apply`, `--move-subscribers <code>`), the plan version tables it writes, and startup validation of registry keys, periods and one default plan. Trials are removed (D-64). Production `--apply` requires the Q-35b values (`07` A13).
- **Tests (real Postgres):** `07` §8 cases 17 and 18; idempotent re-run; a retired plan stays assignable only to existing subscribers.

### ENT-05 — App plan context and limit prompts `M` · needs FND-13, ENT-03

- **Status (D-64): DEFERRED.** Not built in P0. This task is the plan-and-usage view and the over-limit prompts. The read-only plan information screen (`07` §7) is P0 and is not part of this task.

- **Do:** workspace context loads the plan; shared `usePlanLimit(key)` hook; disabled-with-reason create buttons, a plan-and-usage screen and an over-limit banner (no upgrade UI; Q-40); server `plan_limit_reached` / `feature_not_in_plan` handled everywhere a create can fail; refetch after create, invite and connect.
- **Tests (RNTL):** at-limit button disabled with reason; flag-off feature shows a "not in your plan" note; a server 403 shows the same prompt; over-limit banner.

### ENT-06 — Admin screens `M` · needs ENT-04

- **Status (D-64): DEFERRED.** Not built in P0.

- **Do:** under the existing `admin` route: read-only plan list, account lookup by owner email, assign plan, overrides, suspend. Admin-only guard on the client is a convenience; the server decides.
- **Tests (RNTL):** non-admin cannot reach the route; assign-plan flow; override form validation.

---

## Phase 1 (FND) — Foundations

### FND-01 — Unify the API error envelope `S`

- **Why:** auth validation errors are flat `{code,message}` while `errorHandler` and the client expect `{error:{code,message,fields?}}` (`toApiError` falls back to `unknown_error`).
- **Do:** make `modules/auth/requests/utils.ts` and the `emailUnavailable` path return the nested shape; align code casing to lowercase snake_case without breaking the existing screens; update `apiErrorSchema`/tests.
- **Files:** `apps/api/src/modules/auth/**`, `packages/contracts/src/auth.ts`, `packages/api-client/src/errors.ts`, tests.
- **Done when:** existing auth tests updated and green; a test shows the hc client surfaces `code` for a validation error.

### FND-02 — Env scaffolding for inbox names `S`

- **Do:** add the names in `01` §5.7 to the zod env schema (optional until their feature ships, with defaults where listed), `turbo.json` `globalEnv`, and `.env.example`. Fail visibly when a feature flag is on and its required names are missing.
- **Tests:** env parsing tests (defaults, required-together pairs, invalid values).

### FND-03 — Real-Postgres integration test harness `M` · needs SP-05

- **Goal:** tests that run migrations against a real Postgres and exercise repositories (the current API tests mock `@repo/database`).
- **Do:** test utilities in `apps/api/__tests__/utils/` (create schema/db per run, apply migrations, truncate between tests); a CI job with a Postgres service; keep unit tests DB-free and fast. Do not require Redis for these tests.
- **Done when:** CI runs one trivial repository test against Postgres; locally runnable with a documented command.

### FND-04 — Secret box (AES-256-GCM envelope) `S`

- **Spec:** `03` §F — format `v1.{keyId}.{nonce}.{ciphertext||tag}` base64url, 12-byte random nonce, AAD `workspaceId|table|rowId|column`, Node `crypto`, no new dependency; `INBOX_SECRETS_ENCRYPTION_KEY`, `INBOX_SECRETS_KEY_ID`, `INBOX_SECRETS_PREVIOUS_KEYS` for rotation.
- **Tests:** round-trip; wrong AAD fails; tampered ciphertext fails; previous-key decrypt; unknown key id fails; output never logged.

### FND-05 — Workspaces and members schema `M`

- **Not in this task:** `workspaces.billing_account_id` and its FK (`07` §4) are added by `ENT-01`, which runs after this task, because `billing_accounts` does not exist yet. Do FND-05 first.
- **Spec:** `02` §1.1. Tables `workspaces`, `workspace_members` (`user_id` FK `users.id`, partial unique on active membership, `removed_at`), RLS enabled (no client policy), composite-FK target `unique (workspace_id, id)`. Reuse the existing Drizzle conventions in `packages/database/src/schema/auth.ts`.
- **Audit (moved here from DB-05):** `audit_events` (`02` §1.5) and its append-only trigger, which rejects every UPDATE and DELETE. The trigger is custom SQL from `drizzle-kit generate --custom` (`05` rule 5). DB-06 later replaces the trigger function to add the definer-only purge and adds the retention function. Needs PR-05 (DB role) for the role-level checks.
- **Do:** schema file, export from the index, `pnpm db:generate`, custom SQL for the audit trigger, review SQL.
- **Tests:** constraint tests on real Postgres (one active membership per user per workspace; role check; timezone default); an UPDATE and a DELETE on `audit_events` both fail.

### FND-06 — `requireAuth` and `requireWorkspace` middleware `M`

- **Entitlements (DEFERRED, D-64):** the plan flag `inbox.enabled` will be checked per inbox write route (`assertEntitled`, `07` §5.3), not inside `requireWorkspace`, so an off flag will return `403 feature_not_in_plan` on writes while reads stay available. The separate suspension write guard does not gate reads. This task has no entitlement dependency in P0.
- **Spec:** `01` §5.1, §6 rules 1–2. `requireAuth`: Better Auth session via `auth.api.getSession` with `disableCookieCache`/`disableRefresh`; a valid session is enough and a verified email is not required (`createSessionUserReader(getSession, { requireVerifiedEmail: false })` in `apps/api/src/modules/auth/utils.ts`; D-65, Q-DB-4). Platform-admin routes keep `requireVerifiedEmail: true` and the admin role. `requireWorkspace`: loads membership + role from `workspace_members` where `removed_at is null`, ignoring any client-supplied id except the path param; non-member/unknown → 404 `workspace_not_found`; `requirePermission(key)` → 403 `forbidden` (permission registry from `FND-19`; no route checks a role name). A platform admin who is not a member gets 404 like any non-member.
- **Tests:** unauthenticated; an unverified social session passes (creating the first workspace returns 201); non-member; removed member; wrong-role; plan flag off on a write route (403 `feature_not_in_plan`, DEFERRED with the flag, D-64) while the same workspace's read returns 200; an unverified admin still gets 401 on an admin route (the reader returns null, as for no session); headers `Cache-Control: private, no-store`.

### FND-07 — Workspaces API `M`

- **Entitlements (`ENT-01`, `ENT-02`, D-64):** there is no sign-up hook. `POST /api/workspaces` runs `ensureBillingAccount` first, which creates the creator's billing account and Basic subscription when they are missing, in the billing currency that `getBillingCurrency` gives for the validated country and currency (`07` A25), in the same transaction as the workspace. It then locks the account row `FOR UPDATE`, calls `assertWithinAccountLimit(workspaces.max)` against the current subscription's snapshot, and inserts the workspace with `billing_account_id` in the same transaction (`07` §5.1, §5.2). The body has no `planCode`. No workspace row exists yet, so no workspace lock applies. Lock order account → workspace.
- **Do:** `GET /api/workspaces` (selector, includes `timezone`, `role`), `POST /api/workspaces` (self-serve create; creator becomes owner, one transaction; an optional `Idempotency-Key` header, stored per user in `workspace_creation_requests`, makes a retry return the first workspace with 200 and use no extra limit slot; the `workspace.created` audit row, using the `audit_events` table from FND-05, is written in a savepoint so an audit failure is logged and never rolls the workspace back), `GET …/members`. Zod schemas in `@repo/contracts`. Invariant: at least one active owner (service-level, transaction locking the workspace row). Invitations, role changes and settings are FND-17.
- **Tests:** create → owner; list only my workspaces; cross-workspace access 404; `07` §8 cases 22 to 27 and 29 (first-workspace billing creation, `workspaces.max`, no `planCode`, fail closed, suspended, the account currency lock) (D-64).

### FND-08 — api-client: centralised auth and errors `S/M`

- **Why:** cookie injection currently lives in `apps/expo/src/app/_layout.tsx`; AGENTS wants auth headers/errors centralised in `@repo/api-client`.
- **Do:** move the custom `fetch` (web `credentials: 'include'`, native `Cookie` from the auth client) behind an api-client option/provider without changing behaviour; add typed workspace-scoped helpers if useful; keep `ApiError` mapping; 401 handling hook (re-check session once).
- **Tests:** transport selection per platform (mocked), error mapping for nested envelope.

### FND-09 — Theme tokens and contrast `S`

- **Spec:** `04` §3. Blocked on the user's complete semantic token set (D-63; `09` §7). Until it lands, add no FND-09 token list and invent no values; the Figma-named tokens (D-63 map) stay. The names expected in the set are background, foreground, card, popover, primary, secondary, muted, accent, destructive, border, input and ring, with their `-foreground` pairs. The contrast fixes fold into that work: light `ring` (#818CF8, was `focus`) is 2.91:1 on #FCFCFF and light `input` (#E4E0F0, was `controlBorder`) is 1.26:1, and both must reach 3:1 in light and dark. Any temporary alias is marked as one. `muted` now matches gluestack: a background; the muted text colour is `muted-foreground`. Values need design sign-off (Q-FE-8); do not derive them from mockup pixels.
- **Tests:** theme parity test (every light key has dark); contrast assertions for the stated pairs.

### FND-10 / FND-11 / FND-12 — UI primitives (three batches) `M · M · L`

- **Spec:** `04` §2 table. Components come from gluestack-ui v5, copied into `packages/ui` per `.agents/skills/gluestack-ui-v5` and AGENTS.md §9 (D-63). The user runs `npx gluestack-ui@latest add <name>`; each copy is then ported to repo conventions (camelCase files, relative imports inside the package, `constants.ts`, a short comment on each function, `__tests__/`, a public export). Use gluestack props before `className`, and semantic tokens only.
  - FND-10: `Avatar`, `ChannelBadge`, `Badge`, `Chip`, `Skeleton`/`SkeletonRow`, `EmptyState`, `Toast`/`ToastProvider`. Reuse the existing `Banner` from `@repo/ui`.
  - FND-11: `Segmented` (tablist), `SearchInput`, `ListRow`, `PaneLayout`. Reuse the existing `IconButton` from `@repo/ui` (44 pt minimum target, required accessible label).
  - FND-12: `Modal`, `BottomSheet`, `Menu`, `DividerHandle`, `FloatingBottomNav` (focus management, Escape on web, Android back). Spike `Modal` first (focus trap, Escape, Android back) before the rest of the batch.
- **Rules:** Shared primitives must use NativeWind `className` styling; no web-only libs; `accessibilityLabel`/roles; no fake presence prop on `Avatar`.
- **Tests (RNTL):** render, a11y labels/roles, states, 44 pt targets, keyboard behaviour where applicable. Reuse the existing `Icon` from `@repo/ui` for shared primitives.

### FND-13 — App shell, `(workspace)` route group, workspace context `M`

- **Do:** `apps/expo/src/app/(workspace)/_layout.tsx` under the existing `Stack.Protected`; workspace context (selected workspace id from `GET /api/workspaces`, persisted per user); sidebar (web/tablet) and floating bottom nav (mobile) showing every module as designed (D-66); an unbuilt module shows a 'coming soon' toast; replace template residue (`+not-found.tsx` copy, scheme/bundle placeholders) as part of T-003 follow-up.
- **Tests:** guard behaviour; workspace switch clears queries whose key[2] differs (needs FND-14).

### FND-14 — Query client policy `S`

- **Do:** retry only network errors and 5xx (not 4xx except 429); wire `focusManager` to AppState (native) / visibility (web) and `onlineManager` to a network source (`expo-network` after a dependency check); clear queries on logout and on workspace switch; errors never cached as data.
- **Tests:** retry predicate; clear-on-switch; focus triggers refetch.

### FND-15 — Lint boundaries and architecture tests `S`

- **Do:** ESLint `no-restricted-imports`/boundary rules so `@repo/inbox` cannot import `@repo/database`, `@repo/api`, `apps/**`; extend `scripts/__tests__/architecture.test.mjs`; enforce `modules/inbox/**` not importing `integrations/metaNative/**`.
- **Also:** an architecture test forbidding comparisons with role names (`owner`, `admin`, `moderator`, `agent`) outside `@repo/contracts` `permissions.ts` (`08` §3).
- **Done when:** a deliberate violation fails lint; the rule is documented in the PR.

### FND-16 — Contracts: enums, error codes, DTO skeleton `S`

- **Do:** in `@repo/contracts` add the enums of `01` §5.5, error code union of §5.3, (including `plan_limit_reached`, `feature_not_in_plan`, `invitation_invalid`), the entitlement key registry of `07` §3, Zod schemas for `Cursor`, `Workspace`, `InboxCounts`, `WindowInfo`, and stubs for the DTOs of §5.4 that later tasks fill. No runtime server/React dependency.
- **Tests:** schema parse/reject cases; enum values match `01`.

### FND-17 — Invitations, members management and workspace settings `M`

- **Entitlements (`ENT-02`, DEFERRED, D-64):** invitation create checks `members.max` (active members + pending invitations); accept re-checks (active members only) (`07` §5.3).
- **Spec:** `02` §1.1 (`workspace_invitations`, "Workspace lifecycle"); routes in `01` §5.2; error `invitation_invalid` in `01` §5.3.
- **Do:** table and migration; token = 32 random bytes, only the SHA-256 is stored; `POST/GET/DELETE invitations`; `POST /api/workspaces/invitations/accept` (verified session, email must match, one transaction creating or reactivating the membership); `PATCH/DELETE members/:memberId`, `members/me/leave` with the last-owner invariant under a workspace row lock; `PATCH /api/workspaces/:workspaceId`; add a `workspaceInvitation` template to the existing mail module (`apps/api/src/modules/mail`, Maileroo; do not log the link); audit rows for every change (ids only); rate-limit invitation creation per workspace per hour with the existing Redis limiter.
- **Tests (real Postgres):** invite then accept; expired, revoked, reused and wrong-email tokens all return 404 `invitation_invalid`; a pending invite per email is unique; role assignment follows `08` §1.2 (an owner can assign any role, an admin only `moderator` and `agent`, nobody above their own level); removing the last owner is refused; a removed member is reactivated on a new invite; an agent cannot invite; no token or email in logs.
- **Pitfall (D-65):** `requireAuth` does not require a verified email, and social sign-in can return an unverified or missing one. An unverified account that claims someone else's address could otherwise accept that person's invitation. Accept must match the invitee on user id or require a verified email; until `06` Q-61 is answered, the plan takes the stricter option: `emailVerified` on the session user and an exact email match, both checked in the route. Test: an unverified session whose email matches the invitation gets 404 `invitation_invalid`.

### FND-18 — Workspace onboarding and members screens `M`

- **Spec:** `04` §2 routes (`workspace/create`, `workspace/invite/[token]`, `(workspace)/settings/members`). Onboarding: D-61 (`09` §7), `02` §1.1 (the business details columns on `workspaces`; Create) and `packages/contracts/src/workspaceDetails.ts` (`workspaceBusinessDetailsSchema`, `DEFAULT_BUSINESS_COUNTRY`, `DEFAULT_BUSINESS_CURRENCY`) and `BusinessCategory` in `packages/contracts/src/enums.ts`. Open product questions: `06` Q-53 to Q-55, and Q-59 (the country and currency prefill and column defaults) and Q-60 (the plan step, D-64 item 7).
- **Do:** create-workspace is the onboarding screen (first run and switcher). Required: business name, category (free text; the screen suggests `BUSINESS_CATEGORY_OPTIONS`), country and currency (full ISO lists in `@repo/contracts`); the screen always sends all four. Optional: description, website URL, tax ID and company email. The timezone is not a visible field: the client sends it silently, prefilled from the device (default `Asia/Kolkata`). A signed-in user with no workspace is redirected to `workspace/create`; no workspace is created for them. Channel connect and team invite are not onboarding steps (PR-5 and FND-17). Blank optional fields are omitted from the request and never block submit. Website URL and company email get inline validation on their fields, with the same rules as the server (`workspaceBusinessDetailsSchema` and `emailAddressSchema` in `@repo/contracts`); an invalid value must be fixed or cleared before submit. A 422 `validation_failed` response shows its field messages on the matching inputs. Submitting goes through `useCreateWorkspace` (`apps/expo/src/workspaces/hooks`), which sends one `Idempotency-Key` per submission (`createWorkspace` and `createIdempotentRequestKeys` in `@repo/api-client`): the same form keeps its key across a retry, a double tap and the bounded automatic retries (network failure or 5xx, two retries), a changed form gets a new key, and a success clears it; a `200` response means the server replayed the first workspace, which is treated as success. The second step is a display-only plan review (`PlanPicker`, D-64): it shows the prices in the billing currency that `getBillingCurrency` derives from step 1 (`07` A25), and a button that creates the workspace on Basic. It follows the Figma 'Choose a plan' frames (2026-12-07): a comparison table on wide screens and a single-open accordion on narrow ones. Basic is the selected plan; pressing Growth or Pro opens a 'Coming soon' dialog and changes nothing. The comparison also lists the products, members and orders limits, which are not enforced yet (only `workspaces.max` is) and are dummy values (Q-35b). The header has a round theme button and an account button that opens a sign-out dialog; whether a second step fits D-61's "one create-workspace screen" is open (`06` Q-60). Accept-invitation screen (signed-out users sign in and return), members screen with role change, removal, invite form and pending list, workspace switcher in the shell; strings go through the typed strings module (`inboxStrings`, Q-24).
- **Tests (RNTL):** first-run redirect to `workspace/create` for a signed-in user with no workspace; the four required fields alone submit, with the device timezone and no optional values sent; a filled form passes the server's schema, including a valid website URL and a company email; an invalid website URL or company email shows an inline error on its field and blocks submit until it is fixed or cleared; a blank optional field never shows an error; a 422 `validation_failed` shows its field messages on the matching inputs; no timezone field is rendered; the plan review step shows the billing currency derived from the entered country and currency (`07` A25), offers no plan choice, and creates the workspace only from its button; every create request carries an `Idempotency-Key`, a retried or double-submitted form reuses it and an edited form does not; invalid token shows the neutral message; role-gated controls hidden for agents; 44 pt targets and labels.

### FND-19 — Roles and permissions registry `S` · before FND-06

- **Spec:** `08` §1 (roles `owner`, `admin`, `moderator`, `agent`; permission matrix; assignment rules).
- **Do:** `@repo/contracts` `permissions.ts`: permission key union, role → permissions table, `canAssignRole(actorRole, targetRole)` and `canManageMember(actorRole, targetRole)`; export `WorkspaceRole`. No role-name checks anywhere else.
- **Tests:** table-driven test of the whole matrix (`08` §2 case 1); assignment rules (`08` §2 cases 3, 4, 5).

---

## Phase 2 — Database (DB)

All DB tasks: spec in `02` §1; constraint names `<table>_<cols>_unique|_<rule>_check|_<cols>_idx`; RLS enabled with no client policy; composite FKs `(workspace_id, id)`; tests on real Postgres (`FND-03`) for every unique/check/FK that carries a rule.

### DB-01 — Channels, credentials, templates `M`

`inbox_channels` (unique `(type, provider_identity_ref)` globally), `inbox_channel_credentials` (token envelope, `unique(channel_id)`), `whatsapp_templates` (unique per channel/name/language). **Tests:** a number cannot be claimed by two workspaces; deleting credentials on disconnect; template uniqueness.

### DB-02 — Contacts, aliases, customer slice `M`

`inbox_contacts` (unique `(workspace_id, channel_id, identity_ref)`; composite target `(workspace_id, channel_id, id)`), `inbox_contact_aliases`, `customers`, `tags`, `customer_tags`, `customer_notes`. **Tests:** same phone on two channels = two contacts; alias uniqueness; link check constraint; tag uniqueness by `name_key`.

### DB-03 — Conversations, messages, attachments, sequence `L`

`inbox_item_seq`; `inbox_conversations` (unique `(workspace_id, channel_id, contact_id)`, check `needs_action = …`, all list/tab indexes); `inbox_messages` (`seq` unique, text provider id, dedupe unique `(workspace_id, channel_id, provider_message_id, provider_part_index)`, `client_message_id` unique, checks on direction/origin/private/delivery); `inbox_message_attachments`. **Tests:** every check; a contact from channel A cannot be used in a conversation on channel B (composite FK); duplicate provider id and part index rejected; multiple cards and a replay produce exactly one row per array entry.

### DB-04 — Reads, timeline events, quick replies `S`

`inbox_conversation_reads` (no default cursor), `conversation_timeline_events` (shares `seq`), `quick_replies`. **Tests:** unique per member/conversation; shortcut format check.

### DB-05 — Receipts, outbox, connect attempts, uploads, erasure `M`

`inbox_webhook_events` (unique idempotency key, partial drain indexes), `inbox_outbox` (unique `client_message_id`, one send per message), `inbox_connect_attempts` (hash only), `inbox_attachment_uploads`, `inbox_erasure_requests`. (`audit_events` moved to FND-05.) **Tests:** drain index usage by `EXPLAIN` in a test; outbox checks; connect ticket single-use update affects one row.

### DB-06 — Custom migrations `S`

`pg_trgm` extension + GIN index on `search_text`; restricted retention function and the definer-only exception to the audit trigger that FND-05 created (`02` §1.5); **Tests:** API role cannot update, delete or execute retention; scheduler removes only rows older than one year; trigram index present; migration applies on a clean database and is idempotent in CI.

### DB-07 — Repository conventions and cross-tenant test kit `S`

Establish `modules/inbox/repository/*` with `workspaceId` as the first parameter, a lint/test guard that no query omits it, and a reusable fixture that creates two workspaces and asserts a function returns nothing/404 across them. **Done when:** the kit is used by the first repository and documented in the PR.

---

## Phase 3 — Projection domain (PRJ)

Spec: `02` §2. Pure rules are test-first from `02` §4.

### PRJ-01 — Pure rules: status rank, window, preview, search text `M`

`projection/statusRank.ts`, `window.ts`, `preview.ts`, `searchText.ts` exactly per `02` §2.6–2.8, including provider-time anchoring and the safety margin, `failed` rules, normalisation (NFKD, marks removed). **Tests:** catalogue cases 16–28, 60–63 (table-driven).

### PRJ-02 — Pure rules: needs action and unread `S`

`needsAction.ts`, `unread.ts` per `02` §2.4–2.5 (cursor comparison, baseline `greatest(joined_at, connected_at)`, markRead/markUnread cut, cap 100). **Tests:** catalogue 9–15, 40–55.

### PRJ-03 — Inbound write transaction `L`

Implement `02` §2.1: lock the channel; check all supplied sender references across both identity and alias namespaces; hold collisions or changed WhatsApp `from` for review; on resolution or creation, store missing `user_id` and `parent_user_id` aliases as `bsuid` and `parent_bsuid` respectively under the same lock → insert conversation (`ON CONFLICT`) → `SELECT … FOR UPDATE` → duplicate check → `nextval` **after** the lock → insert message → apply rules (last_incoming, reopen, needs-action, preview, sort_at, search_text) → bump versions only on change → mark receipt done, all in one transaction; no network I/O inside.

- **Tests (real Postgres):** catalogue 1–8, 11–12, duplicate inbound no-op, concurrent first messages create one contact and one conversation, racing alias/identity writes and conflicts across `from`, `user_id` and `parent_user_id` hold the receipt without selecting a contact; multiple references to the same contact resolve once and new aliases survive replays without duplicates; a new `from` matched through `user_id` leaves the canonical identity and aliases unchanged; rolled-back seq leaves no dedupe key.

### PRJ-04 — Outbound write path and send gates `M`

`02` §2.1 outbound branch + `01` F2: check message replay by client id and hash; apply gates only to new writes, with connection/window/template gates for provider sends only. Insert the message and hash in one transaction, with an outbox row for provider sends only. Expire both replay records together (§1.5). **Tests:** catalogue 29–39.

### PRJ-05 — Commands: resolve, reopen, needs-action, read, unread `M`

`02` §2.4–2.5 tables: resolve writes `needs_action_cleared_through_seq` and clears the manual flag; reopen; needs-action 422 on resolved; markRead (`open` vs `arrival`, `throughMessageId` ownership check → `message_not_found`); markUnread cut and concurrent-safe upsert. **Tests:** catalogue 9–15, 40–48.

### PRJ-06 — List, tabs, counts, search (keyset) `L`

`02` §2.9–2.10: predicates chosen in code (partial index), unread two-arm query, counts in one statement with caps, keyset on `(sort_at, id)`, filters (`channelId`, dates in workspace timezone; others 422), search validation (min 3, max 100, escaping, ORM only, no raw SQL). **Tests:** catalogue 56–63; paging without duplicates/skips; `EXPLAIN` checks for the main queries on a seeded dataset.

### PRJ-07 — Timeline query `S`

`02` §2.11: two indexed arms ordered by `seq`, keyset `{ s: seq }`, hydrate the retained `sendAbandoned` message projection for “Delivery unconfirmed”, independent of the outbox. **Tests:** catalogue 7 and 36; page boundaries; after the 90-day outbox purge, a fresh page still shows “Delivery unconfirmed” and does not offer Retry.

### PRJ-08 — Concurrency and invariants suite `M`

Dedicated tests for the lock-before-`nextval` rule (two concurrent writers; reader never sees higher seq without lower within a conversation), U1/U2 invariants, idempotent replay, and "no hint before commit" hook point. **Done when:** a failure of the lock order demonstrably fails a test.

---

## Phase 4 — API routes (API)

Every route: Zod input/output from `@repo/contracts`, `requireAuth` + `requireWorkspace` + `requirePermission(key)`, nested errors, cross-tenant 404 test, no content/PII in logs.

### API-01 — Inbox module skeleton, port, DI, feature flag `M`

`modules/inbox/` layout of `01` §3.2; `provider/inboxProvider.ts` (the port: `sendMessage`, `listTemplates`, `startChannelConnect`, `completeWhatsAppConnect`, `getChannelHealth`, `disconnectChannel`, `downloadAttachment`, `verifyAndParseWebhook`, …) and `providerEvents.ts` (normalised events); a fake provider for tests; wire in `app.ts`. **Done when:** modules compile with the fake provider and the architecture lint passes.

### API-02 — Conversations list, counts, detail `M`

Routes of `01` §5.2 backed by `PRJ-06`; detail includes read cursor, forced-unread, needs-action reason, window info (effective `expiresAt`). Cursor opaque base64url.

### API-03 — Timeline and conversation commands `M`

`GET timeline`; `POST read|unread|status`; `PUT needs-action` backed by `PRJ-05/07`. Realtime hook point is a no-op interface (Phase 2).

### API-04 — Send and retry routes `M`

`POST messages` and `POST messages/:id/retry` backed by `PRJ-04` with the fake provider; replay returns 200; 202 for accepted/ambiguous states per `01` F2; private notes (`isPrivate`) never reach a provider.

### API-05 — Channels routes `S`

- **Entitlements (`ENT-02`, DEFERRED, D-64):** the channel row is created in the connect-complete path (META-09/11); disconnect/health here need no check.
  List channels (no tokens), disconnect (deletes credentials, keeps row, writes `audit_events`), health read from the stored state. Permission: `channels.manage` for disconnect; reads need `inbox.read`.

### API-06 — Customers slice routes `L`

Customer for conversation (get/create/link; explicit link only; suggestions by phone match never auto-link), `PATCH`/`DELETE` customer (erasure steps per `02`), tags, notes, summary (orders/total spent/customer since come from a provider interface that returns empty until the orders module exists, `CustomerSummary` has no balance). **Tests:** catalogue 64–70.

### API-07 — Quick replies and templates read `S`

- **Entitlements (`ENT-02`, DEFERRED, D-64):** quick-reply create calls `assertWithinLimit(quickReplies.max)`.
  CRUD for quick replies (admin writes, member reads); `GET templates` returns APPROVED only, filterable by language.

### API-08 — Attachments: uploads, signed URLs, storage adapter `M` · first ask the user about bucket privacy and CORS (Q-31), then add the `STORAGE_*` names to the env schema; the user supplies the values

`AttachmentStorage` interface (`createUploadUrl`, `head`, a server-only bounded read and write for validation, `getDownloadUrl`, `delete` and a server-only `buildKey`) and one S3-compatible adapter on `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` (dependency check first; the Ebat repo uses ^3.735.0). Config from `STORAGE_*` (`01` §5.7), endpoint optional (R2/MinIO), and `requestChecksumCalculation: WHEN_REQUIRED`. Uploads use server-generated staging keys; validated attachments use server-only keys `{workspaceId}/{conversationId}/{messageId}/{attachmentId}.{ext}`. Store keys only.

- `POST attachments/uploads`: reserve a slot atomically (32 outstanding per workspace per `03` §F), then presign a PUT with both `Content-Type` and exact `Content-Length` in the signed headers. Storage must reject a mismatched body before accepting the object. Then check size and declared Content-Type with `head`, inspect the bounded byte stream, and promote the inspected bytes to the server-only key before marking the upload validated. Validation failures transition to rejected; validated uploads become consumed on attach. The 24 h cleanup covers pending, validated and rejected rows and unused objects; remove staging objects after URL expiry.
- `GET …/url`: membership check, short TTL, never stored or logged. `POST …/copy`: retry. Missing storage configuration fails visibly at attachment module startup.
- **Unit tests (in-memory fake):** size and workspace reservation limits, cross-workspace 404, SVG bytes with an allowlisted Content-Type rejected, size mismatch rejected at `head`, replayed PUT cannot alter validated bytes, expired and rejected upload cleanup, no URL in logs.
- **Required adapter contract tests (real R2 and MinIO):** confirm the actual SDK presigner and supported web/native clients send a signed fixed length and that an exact-size body succeeds. Test missing or altered length, short and oversized bodies, and verify a rejected request leaves no object or replacement. Keep direct upload disabled for an adapter/client combination until it passes. A fake adapter or a later `head` rejection cannot establish this guarantee.

---

## Phase 5 — Meta integration (META)

Spec: `03`. All HTTP to Meta goes through `metaGraphClient`; fixtures from SP-01/02/03; no live Meta in CI; every rule below cites its ID in `03`.

### META-01 — Graph client, typed errors, budgets `M`

One `META_GRAPH_API_VERSION` constant for every call; bearer header; typed errors `{ httpStatus, code, subcode, type, safeMessage }` mapped to the `01` §5.3 codes; per-call timeouts; retries **only** for idempotent GETs with backoff; never for sends/uploads/code exchange; Redis budgets per workspace and channel that **fail closed** (`service_unavailable`); logs endpoint name only.
**Tests:** error mapping table; no retry on POST; budget store down → refusal; token never in logs/URL.

### META-02 — Webhook verifier, receiver, receipts `M` · needs SP-09; SP-01 live confirmation is deferred (Q-2): build against the documented signature scheme and fixtures, re-verify when a URL exists

`GET` handshake (constant-time compare, `hub.mode` rule per SP-01) and `POST` receiver for `/webhooks/meta/whatsapp` and `/webhooks/meta/instagram`: body cap → HMAC over raw bytes (fail-closed, no unsigned path) → parse → route by `phone_number_id`/IG account id (unknown → 200 no write + metric per Q-META-2) → one redacted receipt per change with the idempotency key (`03` §D2) → fast 200. Rejection reasons per `01` §5.6.
**Tests:** valid/invalid/missing signature, one-byte tamper, oversize, unknown channel writes nothing, duplicate delivery creates one receipt, log scan for canaries.

### META-03 — WhatsApp parser, inbound mapper, identity `L`

`whatsapp/whatsappWebhookParser.ts` (Zod over every entry/change/message/status), `whatsappInboundMapper.ts` (type table of `03` §B2; unknown → `unsupported` placeholder; reactions ignored; never throw), `whatsappIdentity.ts` (`wa_id` primary, BSUID aliases, never merge by name). Output normalised `ProviderEvent`s consumed by `PRJ-03`.
**Tests:** one fixture per message type; alias matching; unknown type placeholder; multi-element batches.

### META-04 — `webhookDrain` loop `M`

Claim with `SKIP LOCKED`, lease, bounded attempts with backoff, `dead` + metric, status receipts for unknown message ids **held** (not dropped), idempotent by design; runs behind `INBOX_LOOPS_ENABLED`; graceful shutdown. **Tests:** two drainers never process the same receipt; poison receipt goes dead; held status resolves when the message arrives.

### META-05 — WhatsApp status ingestion `S`

`whatsappStatusMapper.ts` + apply via `statusRank` in the `UPDATE … WHERE` clause; error code/title mapped to a safe code (≤64 chars). **Tests:** catalogue 19–25.

### META-06 — WhatsApp send and `outboxSender` `L`

`whatsappSendMessage.ts` (text, interactive per P0 scope, reply context), `outboxSender` loop: claim pending, mark `sending`, call Graph, store the provider id, set `sent`; 4xx → `failed` with safe code; timeout/5xx → leave `sending` until lease expiry → `abandoned` (never re-created); explicit retry reuses the message row. Enforce the W5 recipient hold at send acceptance, retry and queued dispatch.
**Tests:** catalogue 30–36; a contact with valid `phone_e164` and an unresolved identity change returns 422 `validation_failed` at send and retry, with no new outbox work or Meta call; a hold raised after enqueue stops queued dispatch before any provider call; no second call on replay; ambiguous send never auto-resent; status webhook for an `abandoned` id flips it to `sent`.

### META-07 — Media in and out `M`

`attachmentCopier` (host allowlist, no private addresses, redirect re-validation, byte cap while streaming, MIME sniffing, store to `AttachmentStorage`, `copy_status` transitions, retry/backoff) and `whatsappMediaUpload.ts` (upload then send by media id; upload failure fails the send; no link fallback). **Tests:** oversize, wrong type, expired URL → `expired`, failure keeps the message.

### META-08 — Templates sync and send `M`

`templateSync` loop (paged, **complete-or-fail**, keep the old list on failure, delete absent rows only after a full success, APPROVED-only sendable); template send path (name+language exact match, parameter validation → `template_params_invalid`). **Tests:** partial page failure changes nothing; unapproved template → `template_not_approved`.

### META-09 — WhatsApp connect (Embedded Signup) `L` · needs SP-04, PP-5

- **P0 Coexistence (W17):** Offer eligible sellers same-number signup alongside the WhatsApp Business app. Verify mode and echo subscription before success. Store supported app replies once as `native_echo` using the channel and provider message ID.
- **Acceptance tests:** Cover ineligible numbers, failed subscriptions, reconnect, duplicate and delayed echoes. A seller echo updates human reply state in message order without creating unread messages or extending the 24-hour API window. Live sync works with history disabled.

- **Decision gate (post-launch history, Q-45):** before this task is built, decide whether WhatsApp history is offered. The 24 h sync start opens only at onboarding and cannot be recovered later, so if history is offered the sync belongs in this flow (IMP-03 extends it). Recorded in `06` before work starts.
- **Launch guard (D-20; until IMP-03 ships):** the connect start and `complete` never start a WhatsApp history sync. The server refuses any request that asks for history with 422 `validation_failed`, and the UI does not offer the option. Workspaces onboarded before IMP-03 get no history import. That is the accepted cost of the no-history default. IMP-03 lifts this guard.
- **Entitlements (`ENT-02`, DEFERRED, D-64):** `complete` calls `assertEntitled(channel.whatsapp)` and `assertWithinLimit(channels.max)` inside the transaction that creates or reactivates the channel; a refresh never counts (`07` §5.3).
  Server: `…/channels/whatsapp/connect` (ticket = single-use `state`, 60-minute expiry, hash stored) and `…/complete` (ticket-authenticated; single conditional update to consume; exchange code once, never retried; discover number; subscribe app to WABA and read back; encrypt+store token; health check; create channel `connected`; kick template sync). Page: `apps/expo/src/app/connect/whatsapp.tsx` (hold code and `WA_EMBEDDED_SIGNUP` event, dot-boundary origin check, ticket in URL fragment). **Tests:** replayed ticket → 409; cross-workspace ticket → 409; ticket used after 60 minutes → 409; origin check rejects `evilfacebook.com`; no secrets in logs/URLs.

### META-10 — `channelHealth` loop `S`

Read quality/status per channel on a jittered cadence within budgets (Q-META-10); map Meta auth errors to `reauthorization_required`; surface `status_reason` safely. **Tests:** auth error flips status; failures are visible state, not silent.

### META-11 — Instagram connect (OAuth) `M` · needs SP-03, PP-3

- **Entitlements (`ENT-02`, DEFERRED, D-64):** the OAuth callback calls `assertEntitled(channel.instagram)` and `assertWithinLimit(channels.max)` in the channel-creating transaction; an expired `state` fails before any check.
  `…/channels/instagram/connect` (server-stored single-use `state`, 60-minute expiry) and `GET /integrations/meta/instagram/callback` (validate state, exchange code, long-lived token, read account id/handle, encrypt token + expiry, create/update channel, subscribe fields, redirect to app; reconnect must match the account id; generic failure responses; per-IP rate limit; code never in a persistent URL/log).
- **Tests:** a replayed state, and a state older than 60 minutes, are each refused before any Meta call; failure responses are generic.

### META-12 — Instagram inbound and `profileFetch` `M`

`instagramWebhookParser`/`instagramInboundMapper` (messages, echoes, reads gated by the SP-03 result, postbacks, unsend → `is_deleted`), routing by `entry.id`, identity `(channel, IGSID)`; `profileFetch` loop async/fail-soft with placeholder name and retry. **Tests:** profile failure still stores the message; unknown account → no write; echo handling.

### META-13 — Instagram send `M`

`instagramSendMessage.ts` (text; media only if Q-META-3 allows), server window gate, header auth, persist multipart progress and retry block per `02` §2.7; definitive failures carry a safe code and ambiguous attempts become abandoned. **Tests:** window expired → 409 before any call; partial attachment failure surfaces and blocks whole-message retry; a timeout or crash after dispatch cannot make the message retryable.

### META-14 — `instagramTokenRefresh` `S`

Scheduled refresh before expiry with its own threshold; failure → `reauthorization_required` with reason; never send with an empty token. **Tests:** refresh success updates expiry; failure flips status; no silent reuse of an expired token.

---

## Phase 6 — Frontend (UI)

Spec: `04`. Screens live in `@repo/inbox`; route files are thin adapters. Tests with jest-expo + RNTL under `packages/inbox/__tests__/` (mirrors `src/`).

### UI-01 — `@repo/inbox` scaffold, keys, API hooks `M`

Package (via the repo generator, then fix its `src/` test placement), `inboxKeys` factory (`[module, resource, workspaceId, …params]`), `inboxApi`, error mapping, hooks of `04` §5.2 against contracts; fake `ApiClient` test utilities. **Tests:** key[2] is workspace for every key (TA-10); error → UI class mapping.

### UI-02 — Conversation list screen `L`

Tabs (four only) with server counts, search (300 ms debounce, 3–100 chars), filter sheet (channel, dates), rows (avatar initials, channel glyph, bold when unread, time in workspace timezone, preview, badge "99+"), infinite keyset pages, skeleton/empty/no-results/error. **Tests:** TA-02…TA-04.

### UI-03 — Thread: messages, bubbles, timeline cards `L`

Inverted list, grouping (60 s), date separators in workspace timezone, bubbles of `04` §2 (text, media with signed URL, template, placeholder, private note), staff-only Order Draft card, ticks by channel policy (Instagram: single tick), unread divider, "new messages" pill, mark-read triggers (`open`/`arrival`). **Tests:** TA-05, TA-06, TA-13.

### UI-04 — Composer, send lifecycle, drafts `L`

Composer modes (Reply / Private note), attach menu, quick-reply trigger, send button states, pending/failed/"Delivery unconfirmed" handling per `04` §5.4, in-flight store, draft persistence (adapter, cleared on logout/switch), restore rules. **Tests:** TA-07.

### UI-05 — Customer panel and divider handle `M`

Panel sections (contact rows with copy, stats, tags with add/remove, recent orders, notes), unlinked state ("Add customer details"), `DividerHandle` open/closed behaviour exactly as AGENTS §7, persisted preference. **Tests:** TA-01, TA-09.

### UI-06 — Responsive modes and mobile navigation `M`

`pending`/`stack`/`split`/`splitDocked` layout from theme breakpoints; list+slot layout; mobile stack with floating bottom nav and full-screen profile; no navigator mounted while the breakpoint is unknown (static export safe). **Tests:** TA-01, TA-11; SP-08 results recorded.

### UI-07 — States and banners `M`

Window banner and expired composer (WhatsApp: template action; Instagram: explanation), channel disconnected/reauth banner with Reconnect (only with `channels.manage`), offline banner, permission and error states. **Tests:** TA-08, TA-12.

### UI-08 — Channel connect screens `M`

Empty-inbox CTAs by role; WhatsApp signup screen wiring (`META-09`), Instagram connect via the SellerDesk HTTPS setup page in the system browser and the return link with `attemptId` and `workspaceId` (`04` §5.9); setup/health states. **Tests:** role-based rendering; ticket handling.

### UI-09 — Attachments, templates, quick replies UI `M`

Attachment tray (uploading/failed/too large/unsupported), template picker (APPROVED only) with parameter form (React Hook Form + Zod, versions already in the repo), quick-reply sheet. **Tests:** per-state rendering; parameter validation.

### UI-10 — Refetch policy (and realtime seam) `S`

Focus/online refetch of list page 1, open thread, counts, channels; 20 s polling while active and visible; `InboxRealtimeSource` interface with a no-op default (so `REL-04` plugs in later). **Tests:** TA-14 polling/focus parts.

### UI-11 — Native E2E (Maestro) `M`

Replace the stale smoke flow; flows M-01…M-08 from `04` §9 against a seeded staging API. **Done when:** flows pass on at least one iOS and one Android build.

---

## Phase 7 — Hardening and release (REL)

### REL-01 — Observability and redaction tests `M`

Metrics and log allowlist of `01` §5.8; log scanner test with synthetic canaries (phone, email, token, signature, raw payload); alert thresholds proposed in the PR (webhook lag, dead receipts, outbox pending age, channel status, copy failures, Graph budget exhaustion).

### REL-02 — Security review pass `M`

Walk `03` §F and `01` §6: tenancy tests present for every route, webhook negative tests, secret handling, signed URL TTLs, attachment policy, erasure, OAuth state/ticket single-use, rate limits (including the known fail-open auth limiter: record owner and follow-up for that accepted risk), dependency audit. Output: findings fixed or ticketed.

### REL-03 — Performance at scale (SP-06) `M`

Seed 50k conversations and large threads; `EXPLAIN (ANALYZE, BUFFERS)` the list/count/unread/search queries; contention test for the per-conversation lock under bursts; adjust indexes only with evidence. Record numbers in `02` §6.

### REL-04 — Realtime push over SSE (SP-07) `L` · Phase 2

API-hosted SSE stream `GET …/stream` authenticated by the Better Auth session, with Redis pub/sub across replicas (`02` §3). Confirm SP-07 first: the native client can carry the `Cookie` on a streaming request and reconnect after AppState changes. Implement the publisher (after commit, coalesced, never fails a write), the membership re-check every 5 min, and the client `InboxRealtimeSource`. **Done when:** hints-only payloads proven by test; polling remains as fallback.

### REL-05 — Retention, erasure, data-deletion callback `M`

Scheduled purge jobs per the agreed retention (Q-13); customer erasure end-to-end (`02` erasure steps, audit event); Meta data-deletion callback endpoint (`PP-4`, Q-META-11). **Tests:** erasure clears content/mirrors/search text, keeps the conversation; purge bounds.

### REL-06 — Runbooks and alerts `S`

Short runbooks in the repo docs: webhook feed stalled, token expired/reauthorization, outbox stuck, Redis/Storage down, Meta rate limiting, key rotation, data erasure request, kill switch (`INBOX_LOOPS_ENABLED`).

### REL-07 — Launch rollout `M` · needs PP-2/PP-3 outcome

Staging soak with Meta test assets; verify kill switch and rollback; switch the Meta app to live mode only after App Review; monitor the first week against the alert thresholds.

---

## Post-launch backlog (not in M0–M6)

Not part of the M0–M6 critical path or exit criteria. Start only after REL-07 and after each task's gate. Specs: `01` F7, `03` §B10, §C8, §D6. Meta limits in these tasks are UNVERIFIED until Q-46 closes.

### IMP-01 — Imported-message rules and history import schema `M` · needs PRJ-03, DB-03

- **Goal:** Imported history can never change live state. Define the `imported` marker, the exemptions in the PRJ-02 and PRJ-03 rules, and the planned `inbox_history_imports` table, before any importer exists.
- **Do:** Add the `imported` marker to inbound writes. Exempt imported rows from the unread, Needs Action, reopen, notification and window-anchor paths (`02` §2.3 to §2.6, by name; the anchor moves only for the newest customer message by provider timestamp). Order imported rows by provider timestamp. Dedupe on the existing inbound key. Create `inbox_history_imports` (per connection: status, counts, cursor, error; resumable and idempotent) and mark it "planned, post-launch" in `02`. No provider calls in this task. **Decide first:** how imported rows sit in the seq-ordered timeline (`02` §2.2, §2.11); the window anchor and unread baseline both read `last_incoming_at` (`02` §2.4 arm B, §2.6); whether imports change preview and `sort_at` (`02` §2.8). Record each decision in `01` F7 and `02`.
- **Tests:** an imported message never changes unread, Needs Action, status or notifications, and never reopens a resolved or snoozed conversation; an imported newest customer message moves the window anchor only when it is newest by provider timestamp; a duplicate of a live message (workspace, channel, provider message id, part index) is a no-op; a live receipt that matches an imported row promotes it and applies the unread, Needs Action and reopen effects exactly once, and its redelivery is a no-op (`01` F7, `02` §2.3); imported rows sort by provider timestamp and an import never reorders a live message; an interrupted import resumes from its cursor with no duplicate rows; history arriving before or after live messages gives the same final state; imports never consume live send or Graph budgets.
- **Done when:** the tests above pass on the real Postgres harness (`FND-03`); the decisions are recorded in `01` F7 and `02`.

### IMP-02 — Instagram history import job `M` · needs IMP-01, META-12

- **Goal:** After Instagram connect, import existing DM conversations and the 20 most recent messages per conversation, as a background job (`03` §C8). Threads in Requests inactive for 30 days are excluded.
- **Do:** Background job started after connect, bounded batches, resumable and idempotent through `inbox_history_imports`. Graph calls stay inside the M2 budgets and do not consume live-traffic budget (`03` §D6). Auth error (190) stops the job and sets `reauthorization_required` (IG7). Imported messages follow IMP-01 exactly.
- **Tests:** fixture-based pages only, no live Meta (rule 11); crash mid-conversation resumes without duplicates; the 30-day Requests exclusion is applied; an auth error stops the job and flips the channel status; a second full run writes no new rows.
- **Done when:** the fixture import completes twice with identical rows; the limits stay flagged UNVERIFIED until Q-46 closes.

### IMP-03 — WhatsApp Coexistence: history sync in onboarding `L` · needs IMP-01, META-09, META-03 · gated by Q-45

- **Goal:** Offer consenting Coexistence sellers eligible one-to-one history during onboarding (`03` §B10). Live replies already sync through META-09.
- **Do:** Add a seller-consent step to the connect flow, initiate the history sync within 24 h of onboarding, and process history webhooks under IMP-01. Enable history for no workspace until the Q-45 outcome is recorded in `06`. This task lifts the META-09 launch guard (history refused until it ships).
- **Tests:** Declined consent makes no sync call; group-chat history is dropped; a sync request after the 24 h start is not attempted; fixtures only, no live Meta.
- **Done when:** fixture tests pass; the Q-45 outcome is recorded; history is disabled before it.

### MSG-01 — Messenger channel: connect (Facebook Login for Business, Page token, subscription) `M` · needs META-01, META-02

- **Goal:** Connect a Facebook Page for Messenger, direct to Meta, after Instagram and WhatsApp (`01` §2). Integration method: Facebook Login for Business, Page access token, Page webhook subscription. Meta details UNVERIFIED until checked against Meta docs.
- **Do:** Obtain the Page access token, store it encrypted (FND-04, `03` §F), subscribe the app to the Page webhook fields, and create the channel row with the existing status enum. Use the single Graph version and Bearer header (`03` M1). Reuse the channel routes of API-05; uniqueness per `02` §1.2.
- **Tests:** a replayed or expired connect attempt is rejected; no token in logs or responses; a Page already bound to another workspace is refused without tenant detail; fixtures and Graph mocks only (rule 11).
- **Done when:** connect works against mocks; live check pending Q-2 and Meta app review.

### MSG-02 — Messenger inbound, send and history import `L` · needs MSG-01, IMP-01

- **Goal:** Messenger conversations work like Instagram: inbound, text send, and post-launch history import (`03` §C8).
- **Do:** Map Page messages into the existing inbound pipeline with the W6 dedupe key; apply the server window gate on provider time (`02` §2.6), with the Messenger window length UNVERIFIED; send text through the Graph client with the Page token; run history import as IMP-02 with the 20-message limit (UNVERIFIED).
- **Tests:** inbound dedupe; a send outside the window is refused before any Graph call; imported history obeys IMP-01; no token in a query string or log.
- **Done when:** fixture tests pass; live checks pending Q-2.

---

## Appendix — Task dependency summary

```text
T-001 T-002 T-003 ── SP-05 ──► FND-03
T-004 (Meta program) ─────────► SP-01..04 ──► META-02.., META-09, META-11
ENT-01 ─► ENT-02 (P0, D-64); ENT-03 ─► ENT-05; ENT-01 ─► ENT-07; ENT-02 ─► ENT-04 ─► ENT-06 (all DEFERRED, D-64)
FND-01,02,04,16 ─► FND-05 ─► ENT-01 ─► ENT-02 ─► FND-07 ─► FND-17 ─► FND-18
FND-19 ─► FND-06 ─► FND-07 (FND-06 has no ENT edge, D-64)
FND-02 ─► FND-04;  FND-03 ─► FND-05 (its real-Postgres tests)
FND-06 ─► API-01..08 (every route runs requireWorkspace)
FND-07 ─► FND-08 ─► FND-13
FND-05 ─► DB-01..07 ─► PRJ-01..08 ─► API-01..08
API-01 ─► META-01 ─► META-02 ─► META-03 ─► META-04 ─► META-05 ─► META-06 ─► META-07/08
META-09 ← SP-04, PP-5     META-10 ← META-09     META-11..14 ← SP-03, PP-3
FND-09..12 + FND-13,14 + FND-16 ─► UI-01 ─► UI-02 ─► UI-03 ─► UI-04 ─► UI-05..09 ─► UI-10 ─► UI-11
all ─► REL-01..03,05,06 ─► REL-07      REL-04 is Phase 2 (after launch)
Post-launch (not in M0–M6): PRJ-03, DB-03 ─► IMP-01 ─► IMP-02 (also needs META-12)
IMP-01, META-09, META-03 ─► IMP-03            (gate: Q-45 recorded before META-09)
META-01, META-02 ─► MSG-01 ─► MSG-02 (also needs IMP-01)
```
