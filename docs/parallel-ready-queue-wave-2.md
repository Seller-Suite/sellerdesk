# Parallel ready queue — wave 2

Checkpoint: actual main `8046683221c4e72d4fa3e76ce552228e96ffe750` (verify current head before work).
Supplement to [module execution roadmap](module-pr-roadmap.md) and [W01–18 wave](next-parallel-pr-wave.md),
not a new product spec or release claim. Keep Wibey's included capacity working continuously on large,
complete modules where independent ownership exists. Aim for 20+ **actually running** useful workers
whenever genuine ready modules and capacity permit; never manufacture tiny tasks or duplicate active work
to reach a count. Wibey implementation first, ChatGPT only when Wibey is unavailable or for exact
independent review. No log-only tabs.

## Dispatch rules

- **Ready** = approved existing contract + exact source ownership + current base + prerequisites available.
  **Queued** = complete packet with named prerequisite/owner; do not start repeated replacement workers.
  **Active** = observed native worker running, not a tab or plan. **Staged** = exact candidate and verified
  evidence but integration/gate/migration/policy held. **Merged** = normal reviewed exact-head all-required
  CI merge, not production ready. Distinguish finished, waiting on tests/review, blocked, and actual running.
- One worker delivers the complete module: existing API/contract and current actor authorization, typed
  client, mounted responsive UI where supported, failure/empty/loading/refusal/retry/unknown and retained
  callback/epoch cases, exact tests and limitations. Reuse prior branches/artifacts; no duplicate feature or
  test lane. Prepare additive patch for shared route/composition/barrels; central owners alone reconcile
  shared paths and migrations. Start on verified latest main; preserve exact accepted work.
- No local dependency install, paid execution, credential entry, external provider, customer data, deploy,
  migration application or gate enablement. Wibey prepares clean exact local commit and test results; central
  publisher handles ordinary PRs, not Wibey pushes. New code PR gets `@coderabbitai full review` once;
  independent ChatGPT exact-head review when unavailable, Wibey correction, full fresh CI, normal merge only.
  No direct main/force/bypass.

## Wave 2 module packets

**W19 Workspace onboarding and creation recovery — ready.** Own
`apps/expo/src/workspaces/hooks/useCreateWorkspace.ts`, `useWorkspaceSetup.ts`,
`apps/expo/src/app/workspace/create.tsx`, onboarding-specific UI/tests;
`packages/api-client/src/workspaces.ts` create-only adapter if necessary.
Reuse current POST/idempotency, plan and workspace list contracts. Current success writes old-user cache
and calls old onCreated after await; abort is mount-only. Implement current account/session/attempt proof,
immutable request/key, one unresolved attempt, explicit original-key retry (never offline replay),
authoritative listed workspace before selecting/navigating, current rendered draft and callback ownership.
Responsive setup/recovery/denial and A→B→A/unmount/late response tests. No paid plan choice or new
subscription behavior. Coordinate workspace selection interface, not its implementation, with W20.

**W20 Workspace switch and shell privacy — ready, independent of W19.** Own
`apps/expo/src/shell/hooks/useWorkspaceSelection.ts`, `workspaceSelectionStorage{,.web}.ts`,
`workspaceContext.tsx`, workspace switcher/selection tests; reserve provider cache utility change with
W27 owner, no QueryProvider edit. Use current list/selection API, scope actual current actor and listed
membership, per-visit generation, serialized last-intent storage writes, fail-closed missing/revoked
selection and stale same-account callbacks; scope-correct cleanup, no stale private cache rendering,
responsive shell keyboard/touch and delayed storage/same-ID recovery tests. Coordinate any storage
compatibility change with W25, not parallel edits.

**W21 Authorized catalog reads — ready feature-specific; shared product route adapter queued for central owner.**
Own `apps/api/src/modules/products/queries.ts` and product GET-only route/read test paths, catalog reader/client
error states as required without editing product create/variant mutation host. Existing catalog GET list
products/variants/options read by workspace after middleware. Validate actual session user+member, active workspace
and live products.read in the same snapshot as bounded projection; current actor, literal search and existing
cursor contracts unchanged, malformed/cross-scope/refusal and real disposable PG member-rebind/demotion/deletion
tests. Authorize current responsive read UI scope without inventing archived/media/cost behavior. Central
integrates additive GET adapter in products/routes.ts, coordinating variant owner; no writes/gate.

**W22 Authorized Orders reads — ready feature-specific; Orders route adapter queued.** Own
`apps/api/src/modules/orders/readOrders.ts`, its read-only service tests and precise read request type delta;
central Orders owner alone handles shared routes/types. Current list/detail reads trust middleware scope;
search actor fingerprint does not prove current member. Validate actual user/member/active workspace and
current orders.read in projection snapshot; intersect actual inbox.read for permitted conversation relation,
preserve legacy/modern contracts, private POST search and bounded cursors. Wire same current response semantics
into existing screen without lifecycle edits. Real PG rebind/demotion/workspace deletion/foreign and malformed
cursors, legacy compatibility and retained private read handlers. No order writes.

**W23 Authorized payment/refund history — ready.** Own
`apps/api/src/modules/orderPayments/readPaymentHistory.ts`, history-specific route/type delta and tests;
payment-history view/client only as necessary, coordinate W09 settlement without touching ledger write code.
Existing SQL checks workspace/member role but not session user. Bind actual validated user+member, active
workspace, orders.read in same snapshot; preserve immutable entry/amount and bounded history cursor, private
refusal/no cross-order leaks; real PG rebind/role/deletion and current UI denial/late page tests.
No settlement/recovery/receipt write, payment gateway or amount policy.

**W24 Mounted read-only customer segmentation — ready host; actual customer route additive integration queued
with canonical customer owner.** Reuse merged #120 scoped read-only API/client/rules/counts; own dedicated
`apps/expo/src/customerSegments/*` host, tests, additive Customer action patch. Current account/workspace/member/
permission proof, private rule body, strict authoritative count/search, no invented segments, bounded paging,
denial/cache retirement, accessible narrow/wide UI; actual host tests via existing synthetic transport.
No contact export, campaign, writes, outstanding balance or new metrics. Coordinate customer privacy #133
and directory ownership.

**W25 Brand compatibility complete module — ready audit and staged implementation, coordinated W20/W19 as needed.**
#87 display-only left visible SellerDesk strings in settings/workspaceMembers/Inbox readiness/template and
compatibility-critical IDs. Own exact remaining visible brand strings tested against actual source (exclude
prior accepted branding); `docs/branding/compatibility.md` explicit compatibility matrix and dedicated
synthetic tests. Stage theme storage migration with old key authoritative in mixed-version clients; W20 owns
workspace selection storage changes. Stage SELLERSET_WEB_URL alias in env schema/turbo only, conflicting aliases
fail closed, default visible mail display name SellerSet only when no override, preserve mail display override.
Preserve all protocol/security keys (SecureStore, OTP hash context, Redis rate limiter, trusted IP header, auth
schemes/links/domains) byte-for-byte, no destructive migration, key rotation, auth namespace changes, paid
service or user data. Verify old/new compatibility, mixed-version reads/writes, conflict/rollback, no accidental
identifier changes; document what must remain until owner-approved migration. Single module, not a series of
cosmetic tiny PRs.

**W26 Real device network dependency — cloud designated worker only, dependency-only prerequisite.**
SDK57 currently `expo ~57.0.34`, RN0.86.3; add exact `@react-native-community/netinfo@12.0.1` ONLY to
`apps/expo/package.json` and `pnpm-lock.yaml`, verify official SDK/native compatibility and pinned integrity,
no unrelated resolution churn. Authorized cloud frozen install/audit and actual native iOS/Android builds
plus required CI; no Mac/Wibey install, no production. If package compatibility unsupported or audit/build fail,
hold rather than workaround. Root approves merge; W27 cannot publish implementation until exact dependency merged.

**W27 Native connectivity/query lifecycle — queued implementation against W26; prepare injected port and adapter
tests/spec independently now.** Own `apps/expo/src/providers/queryProvider.tsx`, dedicated connectivity
adapter/test paths; W20 coordinates existing cache utilities. Current provider uses AppState focus only,
no onlineManager. Wire actual native NetInfo state; unknown/null/disconnected fails closed for private reads/
explicit writes, browser connectivity remains native web semantics; register/cleanup one subscription, no stale
event across user/session or remount, reconnect only permitted fresh read; do not implicitly resume paused writes
or infer success. Reuse current explicit request/unknown recovery gates; test offline mount, delayed initial
state, reconnect/foreground, teardown, unsupported/unknown network and explicit no queued mutation replay.
No gate/activation. Prepare exact injected adapter without installs; publish after dependency merge and full
CI/native builds, state actual physical-device test limitation.

**W28 Settings hub and honest plan comparison — ready dedicated Settings host; central shell link queued.**
Own dedicated `apps/expo/src/settingsHub/*`, its route screen and tests, reuse current account/business/member
route actions and `packages/contracts/src/plans.ts` PLAN_CATALOGUE via existing planPicker presentational
components only. Verify current account/workspace/permission; show supported settings links only, plan.view
comparison as explicitly illustrative catalogue terms (not active subscription, current entitlement/usage,
or purchasable offer). Show only supported non-purchasable fields, never present dummy prices as actual;
`purchaseEnabled:false`, proposed/unconfirmed terms clearly identified, hide unsupported/unauthorized actions;
narrow/wide focus and stale navigation tests. No payment, billing lifecycle, entitlement enforcement,
subscription settings mutation or invented preferences. W31 central shell owner integrates additive
navigation/title patch; no duplicate Settings routes.

**W29 Workspace Overview and setup status — ready.** Own `apps/expo/src/app/(workspace)/home.tsx`,
dedicated `apps/expo/src/overview/*`, Overview tests. Existing home shows account/username and sign-out link;
preserve existing authorized admin/account/sign-out actions. Compose actual selected workspace name/role/timezone
and available supported authorized workspace/profile/readiness GET results; do not derive capability from mockups
or claim connected provider. Distinct setup states and actionable actual supported navigation, literal status/
unknown/unsupported, no fabricated business KPI, counts, revenue, usage or new provider checks.
Session/workspace/refusal/late result proof with read-only queries, responsive accessible states, no live/onboarding
write. Coordinate W28 route actions and W20 selection interface without editing their files.

**W30 Global workspace-list session-safe read — ready.** Own
`apps/expo/src/workspaces/hooks/useWorkspaces.ts`, `packages/api-client/src/workspaces.ts` list-only adapter
(coordinate W19 create-only), GET-only route/list adapter in `apps/api/src/modules/workspaces/routes.ts` via
central owner, service authorization and list tests. Existing listWorkspaces validated session user ID and typed
list response; bind current exact session/client on request and settle, no cache retained or stale account list
displayed on same-ID readiness/transport ABA, no paused read from retired account. Scope-correct abort/refusal/
empty/error, real synthetic role/member removal/foreign list and mounted route/list recovery tests; no create,
membership writes or upgrade. W20 owns actual selection, W30 only authoritative list.

**W31 Shell navigation, route-title and deep-link accessibility — ready, central shell ownership.**
Own `apps/expo/src/shell/workspaceShell.tsx`, `shell/utils.ts`, header/sidebar/bottom navigation and shell
route tests as necessary; do not edit W20 selection/storage or W27 provider. Use actual supported routes
including order detail, team members, business settings and future W28 hub; current permission/role and membership
must determine supported navigation, correct selected state/back behavior and accessible headings at narrow/wide,
actual deep route loading/refusal/not-found with focus restoration; no fake links or permission leakage,
no new writes. Receive additive nav request from W28/W29 only when host verified; serialize shared route
composition. No claimed physical device result without actual run.

**W32 Global admin read boundary — ready, existing role-guarded module.** Own
`apps/expo/src/app/admin/index.tsx`, `@repo/auth` admin read-only UI/hooks and admin-specific tests, existing
admin GET server guard/test paths (no global admin mutation or account data). Verify current validated session,
verified global admin role and current exact client/session scope before dispatch and after data; role revocation,
logout/transport changes, retained callback/multi-account tests, bounded current authorized list/empty/error/refusal
and accessible narrow/wide UI. Synthetic records only; no real admin data accessed, no account edits/deletes/invites.
Keep existing server auth guard and mutation capabilities unchanged; coordinate if shared auth middleware touched.

All W19–W32 are complete modules or explicit dependency/central-integration prerequisites, NOT 14 observed active
workers. No new worktree if existing owner is already handling exact packet.

## Keep the queue full

At every active worker completion/check, inspect verified current main/open PRs, exact candidates, active Wibey
tasks/meter and path owners. Refill free capacity with complete nonoverlapping modules from prior wave plus these,
and pre-plan the next wave while current work runs. Group dependencies and UI/API/auth/tests into large vertical
flows; no fragmentation to inflate counts. Assign a named owner and exact input/output/boundary per packet, with
acceptance and blocked prerequisites. If a real independent module is blocked, preserve the staged artifact,
resolve the specific dependency and move another ready module forward. Policy/provider/durable migration items remain
held, not reimplemented with invented assumptions. Explicitly flag if fewer than 20 real independent modules remain;
never report queued tabs as active. Keep roadmap current as main moves, not repetitive logs.
