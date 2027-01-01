# SellerSet parallel delivery waves — 2027-01-01

Baseline: main `d5704fe921fef6689298e01b7f5c47c7c73d4bcd`. This is a delivery plan, not a new product spec. [Module roadmap](module-pr-roadmap.md) and approved designs remain authoritative. Use native Wibey and ChatGPT in parallel, targeting 20 genuine independent worktrees when capacity and ready full-flow lanes allow. No paid credits; all npm/pnpm installation or lockfile regeneration belongs on ChatGPT Cloud. No production actions, real customer/provider data, paid services, or CI bypass.

## Wave 1 — complete independent flows now

All workers use an isolated worktree on verified main. The customer feature workers own new feature-specific source/test files, with private additive exports only during local validation; the integration owner will serialize actual package exports and route mounting after review.

| Lane                                     | Ownership                                                                                 | Acceptance / limits                                                                                                                                                          |
| ---------------------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0-18 customer tags                      | dedicated customerTags API/service, contract, SDK, responsive controlled editor and tests | exact workspace/current actor, documented NFKC lowercase name key, transactional assignment/CAS and refusal; no global tag delete or live write gate                         |
| P0-18 existing customer profile metadata | dedicated customerProfileEdit API/contract/SDK/UI/tests                                   | versioned display name and location only; update linked conversation search text as documented; no contact identity/new/guest/erasure changes                                |
| P0-18 internal customer notes read       | dedicated customerNotes read API/contract/SDK/controlled panel/tests                      | bounded keyset list, actor/customer proof, no-store, stale/refusal/error and responsive states; mutation flow held for author/replay/version/deletion policy                 |
| P0-20/21 settings landing                | settingsLanding feature, existing settings route, dedicated mounted tests                 | current root/workspace/member proof and actual supported navigation; no new billing, unsupported team mutation, native connectivity or write activation                      |
| P1-02 conversation assignment            | existing inboxAssignment API/contract/SDK/assignment UI and tests                         | documented role + revision/CAS, root-bound actor/workspace and permission proof, offline/refusal and stale behavior, staged default-off; no shared inbox mount/provider send |

Local tests must execute the actual entry point. Independent reviewer reads exact changed source and checks meaningful happy/error/tenant/actor/stale cases. No source overlap or shared index collision. If admission fails, hold publication until it recovers.

## Wave 2 — recover CI and integrate ready candidates (historical recovery plan)

GitHub Actions runner admission must recover first. Retry only failed jobs from existing runs; verify exact head, six CI jobs, current actual main/overlap, independent review and normal merge. No budget change or visibility change is implied.

- Existing 12 open PRs: #179 manual order guard, #181 Instagram projection, #185 catalog metadata editor, #186 responsive products, #187 WhatsApp provider acceptance, #188 order-first inbound acceptance, #189 customer directory/recent orders, #165 inbox readiness, #191 SDK root authority, #192 outbox reliability, #193 admission budget, #194 receipt observability. All were reviewed; stopped jobs did not run. Local focused tests and evidence do not replace hosted CI.
- Team membership candidate waits for #191 to actually merge (#182 landed). Reverify exact preimages and combined fixture; independently review and run fresh CI.
- Publish three already independently reviewed, locally validated candidates after recovery: W41 guarded variant-to-stock history (163 tests), AI draft acceptance (six real-PG +227 existing tests), invoice settlement acceptance (four real-PG +30 existing tests). Keep gates off.
- Serialize Wave 1 public exports, API app composition, actual mounted navigation and shared fixtures in one integration lane; reconcile exact paths, use approved flags default-off and repeat whole tests. Do not present staged candidates as shipped.

## Wave 3 — finish policy-dependent MVP, then eligible P1

- P0-02/04/08 manual and chat-linked creation/product recovery: owner-approved durable pending operation ID/fingerprint retention, server receipt reconciliation, no payload storage; finish preserved candidates, not duplicates.
- P0-03 named/new/guest customer identity, consent/retention; P0-05 versioned order edit/reservation and pricing; P0-12 payment/refund COD/overpayment/evidence; P0-13/14 invoice numbering/GST/immutability/PDF/share, expiry and channel; P0-19 erasure/retention; require explicit product policy before activating or implementing unsupported semantics.
- P0-15/16/17 channels: integrate actual mounted readiness, supported composer/retry and provider capability only after #165/#192/#193/#194 and approvals. No live Meta keys or sends.
- P0-21 team/invite: membership authority and real integration first, then approved invite lifetime/limits/delivery/retention.
- P0-22/23/24 AI copilot, opt-in reply, customer-confirmed order: draft-only remains default; model provider, opt-in, retention, confirmation and review policy required before anything automatic.
- P0-25/26 integrated acceptance: exact main real DB, web and native, mobile accessibility, release rollback/readiness. No launch claim until actually verified. Full merged-main local suite previously interrupted by cloud reset; do not claim it passed.
- Eligible P1 follow after stable P0 and policy: collaboration filters/quick replies/templates/media, segmentation, basic automations, low-stock thresholds, confirmed dashboard metrics, UPI link semantics, notifications/business hours, Messenger and billing. No invented metrics, entitlement values, thresholds or policy.

## Execution cadence

Review actual worker status, ownership, dependency availability, test outcomes and available account quota during active work. Refill freed workers with real independent full flows, not duplicate tabs. Background monitoring uses the supported schedule and material events. For every published code PR request `@coderabbitai full review` once; use independent ChatGPT review if the bot is unavailable, correct substantive issues, and merge only through verified normal expected-head GitHub CI. No routine logs, no direct main or force pushes; Wibey does not push. Refill worktrees based on actual progress, not tab counts.

## Execution checkpoint — evening Jan 1

Hosted CI admission recovered. Fifteen PRs merged normally after independent review and all six checks: #179, #181, #187, #185, #186, #188, #165, #189, #192, #193, #197, #196, #194, #195, #191. Current baseline `c0592c598a839a1868f11fbf4d6fc53bcb6021b2`.

| Next parallel wave                   | Owner / dependency                                                        | Verified state                                                                                                                                |
| ------------------------------------ | ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Conversation assignment #198         | existing isolated author, exact coverage correction                       | 39 new tests; 86 assignment tests pass locally, fresh hosted CI required before customer shared-index composition                             |
| Integrated order journey #199        | test-only isolated suite                                                  | 23/23 local dedicated cases; synthetic route acceptance, not real device/server                                                               |
| Staged AI connection proof #200      | separate AI feature files                                                 | exact independent source review, nine correction regressions, default-off/unmounted; hosted CI required                                       |
| Customer profile + tags + notes      | single serialized integration owner                                       | 53 exact reviewed source postimages; local combined 105 tests, wait for #198 shared SDK exports; no customer note mutation or identity change |
| Team + settings landing              | separate feature ownership; serialized settings fixture/shell integration | #191 actual merged, reconcile latest proofs; independent combined review and fresh CI                                                         |
| Instagram setup                      | existing dedicated Wibey worktree                                         | no real provider; retained callback fix in progress                                                                                           |
| Operational release readiness        | existing dedicated Wibey worktree                                         | fail-closed schema parsing correction; no secrets/activation                                                                                  |
| Real-store/native acceptance         | independent evidence lanes                                                | hosted PostgreSQL runs pass for landed PRs; full local merged regression interrupted, physical native/device and NetInfo unproven             |
| Manual order/create product recovery | preserved independent candidates                                          | waiting for approved encrypted pending receipt policy; no duplicate workers or guessed retention                                              |

Keep P0 highest priority. Continue major-module planning and run independent ready lanes while reviewing and merging. No fabricated parallelism: some flows are dependent on product policy and must stay staged. Full module means supported UI + contract/API + authorization + tests, not a claim of production readiness.
