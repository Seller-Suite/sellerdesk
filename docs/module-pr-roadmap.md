# Module PR roadmap

Planning checkpoint: 2026-12-30, 23:40 IST. Repository baseline:
[main at 7c277079](https://github.com/Seller-Suite/sellerdesk/commit/7c277079a3b00962d002d8b08f823f719ffa213e).
This is the execution plan for complete module flows, not a new product spec. Product priorities
come from [product-roadmap.md](product-roadmap.md), [AGENTS.md](../AGENTS.md) and the
[unified inbox roadmap](unified-inbox/09-pr-roadmap.md). Use the approved responsive designs;
do not infer a supported feature from a mockup.

The order-first journey is Conversation → Customer → Order → Invoice → Payment → Fulfilment.
SellerSet is the intended brand direction; the open [#87 display brand PR](https://github.com/Seller-Suite/sellerdesk/pull/87) owns its implementation and
existing product-roadmap edits. This document does not rename files, change runtime gates or
authorize deployment.

## 1. Evidence and current queue

The following PR statuses were checked against GitHub at the checkpoint. Merged means code
landed, not that provider access, production readiness, full module coverage or release is proven.

| Area                   | Verified merged foundations                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Remaining work                                                                                                                                                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workspace and shell    | [#15](https://github.com/Seller-Suite/sellerdesk/pull/15), [#29](https://github.com/Seller-Suite/sellerdesk/pull/29), [#30](https://github.com/Seller-Suite/sellerdesk/pull/30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Settings, full membership lifecycle and release readiness                                                                                                                                                                                |
| Inbox/channels         | [#32](https://github.com/Seller-Suite/sellerdesk/pull/32), [#35](https://github.com/Seller-Suite/sellerdesk/pull/35), [#36](https://github.com/Seller-Suite/sellerdesk/pull/36), [#39](https://github.com/Seller-Suite/sellerdesk/pull/39), [#48](https://github.com/Seller-Suite/sellerdesk/pull/48)                                                                                                                                                                                                                                                                                                                                                                                                                              | Verify actual mounted receipt/send/retry, channel connection and provider readiness                                                                                                                                                      |
| Order foundations      | [#40](https://github.com/Seller-Suite/sellerdesk/pull/40), [#46](https://github.com/Seller-Suite/sellerdesk/pull/46), [#50](https://github.com/Seller-Suite/sellerdesk/pull/50), [#51](https://github.com/Seller-Suite/sellerdesk/pull/51), [#63](https://github.com/Seller-Suite/sellerdesk/pull/63), [#68](https://github.com/Seller-Suite/sellerdesk/pull/68), [#71](https://github.com/Seller-Suite/sellerdesk/pull/71), [#72](https://github.com/Seller-Suite/sellerdesk/pull/72), [#76](https://github.com/Seller-Suite/sellerdesk/pull/76), [#77](https://github.com/Seller-Suite/sellerdesk/pull/77), [#79](https://github.com/Seller-Suite/sellerdesk/pull/79), [#80](https://github.com/Seller-Suite/sellerdesk/pull/80) | Complete manual/chat-linked customer-to-order UI and safe order editing; [#84](https://github.com/Seller-Suite/sellerdesk/pull/84) read-only status quick-edit menu is open; gated paths remain off                                      |
| Fulfilment and returns | [#55](https://github.com/Seller-Suite/sellerdesk/pull/55), [#57](https://github.com/Seller-Suite/sellerdesk/pull/57), [#60](https://github.com/Seller-Suite/sellerdesk/pull/60), [#61](https://github.com/Seller-Suite/sellerdesk/pull/61), [#69](https://github.com/Seller-Suite/sellerdesk/pull/69), [#79](https://github.com/Seller-Suite/sellerdesk/pull/79)                                                                                                                                                                                                                                                                                                                                                                   | Prove all supported transitions in mounted mobile/web workflows; [#83](https://github.com/Seller-Suite/sellerdesk/pull/83) is open                                                                                                       |
| Catalog and inventory  | [#49](https://github.com/Seller-Suite/sellerdesk/pull/49), [#53](https://github.com/Seller-Suite/sellerdesk/pull/53), [#54](https://github.com/Seller-Suite/sellerdesk/pull/54), [#59](https://github.com/Seller-Suite/sellerdesk/pull/59), [#62](https://github.com/Seller-Suite/sellerdesk/pull/62), [#64](https://github.com/Seller-Suite/sellerdesk/pull/64), [#70](https://github.com/Seller-Suite/sellerdesk/pull/70), [#81](https://github.com/Seller-Suite/sellerdesk/pull/81)                                                                                                                                                                                                                                             | [#82](https://github.com/Seller-Suite/sellerdesk/pull/82) mounted private stock/history is open; create/adjust/edit flows need integration; [#86](https://github.com/Seller-Suite/sellerdesk/pull/86) guarded stock draft/dialog is open |
| Payments               | [#58](https://github.com/Seller-Suite/sellerdesk/pull/58), [#73](https://github.com/Seller-Suite/sellerdesk/pull/73), [#75](https://github.com/Seller-Suite/sellerdesk/pull/75)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Complete invoice and order-linked settlement journey; never infer payment from link/share                                                                                                                                                |
| Customer privacy       | [#52](https://github.com/Seller-Suite/sellerdesk/pull/52), [#77](https://github.com/Seller-Suite/sellerdesk/pull/77), [#80](https://github.com/Seller-Suite/sellerdesk/pull/80)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Customer workspace/profile/tag actions and policy-reviewed erasure                                                                                                                                                                       |
| AI                     | [#47](https://github.com/Seller-Suite/sellerdesk/pull/47), [#66](https://github.com/Seller-Suite/sellerdesk/pull/66)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Draft-only provider-neutral foundation, not live autonomous agent                                                                                                                                                                        |

### Open PRs and preserved or active work (not merged)

These are candidate streams, not released capabilities. Inspect their exact latest commits,
test results, file ownership and current main before reusing. Do not restart a stream while
its worker is active; reconcile the original artifact rather than reimplementing it.

- Capability read API/client/hook with actual validated currency: [#85](https://github.com/Seller-Suite/sellerdesk/pull/85) is open; prerequisite for real write affordances and immediate pre-dispatch proof.
- Manual order creation: private customer/product picker and line-item foundations, draft and
  submission work; native screen composition has been assigned. New/guest customer semantics
  are not implied by the UUID customer contract.
- Product creation: private typed client, form/coordinator and response reconciliation candidate;
  native screen composition has been assigned.
- Stock adjustment: [#86](https://github.com/Seller-Suite/sellerdesk/pull/86) is open with the guarded typed client/draft/dialog; actual hosted flow is downstream of capability and inventory mounting. Stock history #82
  and fulfilment #83 have separate active review ownership.
- [#84](https://github.com/Seller-Suite/sellerdesk/pull/84) is the open read-only order status quick-edit menu, not a catalog edit or write flow. [#87](https://github.com/Seller-Suite/sellerdesk/pull/87) is the open visible SellerSet branding update. Confirm what the current backend actually supports before integrating. No candidate is a release
  claim merely because its isolated tests pass.

## 2. How PRs must work

Each work item below is a **vertical delivery flow** including supported API/schema, typed client,
responsive mounted UI, unit/contract/route tests, database tests when relevant, and integrated
acceptance evidence. Reuse merged or private foundations rather than creating duplicate endpoints.
Where an end-to-end feature cannot be safely active, complete and test the code using synthetic
fixtures with the runtime capability off; the PR description must explicitly name the remaining
dependency, gate, policy or provider readiness requirement. Never merge a fake button, dummy
metric, partial write path or unsupported state as if a module is finished.

One worker owns a flow and writes its feature-specific paths. A single integration owner per
shared surface coordinates exports, actual route mounting and migrations, using reviewed patches.
The roadmap path prefixes below are ownership boundaries, not permission to rewrite a whole
directory. Confirm actual paths, file lists, and current branch before coding. Tests mirror owned
paths. No two workers write the same path at the same time. Where a new module is needed, use
the repository conventions, not a second app.

**Shared collision locks:** actual route files and navigation/shell membership/auth providers;
API composition/startup and middleware; shared contract/API-client index exports; database
schema files and Drizzle migration journal/snapshots; UI/theme primitives; global settings and
tenant/cache utility files. Reserve these for a named integration owner. Workers can deliver
feature-specific changes independently, but inclusion, migration numbering and mounting are
serialized. Do not change installed packages, use paid services or bypass reviews to scale tabs.

## 3. P0 module PR plan

Labels are stable work IDs, not predicted GitHub PR numbers. Dependencies identify execution
order, not a reason to block unrelated implementation. Within a module, own the entire flow
including its test fixtures and failure states.

| ID / flow                               | Complete deliverable and acceptance                                                                                                                                                                                                                                                                                                                      | Dependency / feature ownership                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| P0-01 Effective write capabilities      | Authenticated tenant-scoped read of actual default-off endpoint availability, current member, permissions and canonical currency. Strict client/no-store, zero cross-scope reuse, denial latch, stale response and immediate fresh-proof/refetch tests. No write flag enabled.                                                                           | Open #85; workspace capability-only API/contracts/client/hook. Shared entrypoint owner integrates first.                                 |
| P0-02 Manual order: existing customer   | Approved modal/full-screen native; masked customer selection, in-modal product/variant pick, signed-in scope, quantity/price/discount/tax/shipping/notes and method-dependent fields; server totals and snapshots, review and explicit confirmation, exact idempotency and reconciliation. Real API/DB, mounted web/narrow/native interactions verified. | P0-01; existing #76/#77/#79/#80 and preserved order workflow; order-create-specific app files, route owner mounts.                       |
| P0-03 Customer create and guest/walk-in | Define policy for named customer, contact consent, optional identity and guest retention/erasure, then implement server-authorized creation/selection and same order workflow. No fabricated shared customer or guest UUID.                                                                                                                              | Policy decision then P0-02; customers mutation/API and customer-create UI, composition with Orders delegated.                            |
| P0-04 Chat-linked order                 | From an authorized conversation, select/prefill real customer and link verified conversation, reuse the exact validated order flow, seller reviews; success links to actual order, no automatic send. Conversation cross-tenant/mismatch and stale selection tests.                                                                                      | P0-02 plus P0-15; inbox commerce action ownership, not manual order internals.                                                           |
| P0-05 Order editing and reservation     | Eligible versioned edits, immutable sale snapshots, server totals, transactional reservation release/reacquisition and explicit rejection of invalid transitions, idempotent retry, concurrent real-PG cases. UI offers only supported actions.                                                                                                          | Order-policy decision for held versus confirmed, #55/#69/#79/#80; order-edit service and form own paths; order detail integration owner. |
| P0-06 Fulfilment and cancellation       | Verify correct method-specific state/action visibility for confirm/process/pack/unpack/ship/deliver/cancel, tracking/no-tracking where permitted, version and reservation/deduction exactly once. Complete state matrix and concurrent real-PG tests, actual mobile/web action queues/detail.                                                            | Existing merged lifecycle, finish #83; fulfilment-specific detail and service paths.                                                     |
| P0-07 Returns/RTO and restock           | Request/approve/receive/reject where allowed; inspected explicit restock, cancel/retry version and actor checks, no implicit physical stock from refund or return status. Actual detail/queue UI and concurrent DB tests.                                                                                                                                | P0-06 transition contract and #69; return/restock-specific paths.                                                                        |
| P0-08 Catalog add product               | Full product creation with supported category/name/description, price and variant option selection, valid SKU/discount/tax, exact currency, durable key/replay and 201 snapshot checks; review and actual refresh on confirmed creation. No fake initial stock; no images until private storage supports them.                                           | P0-01, existing #54/#59/#70, preserved product create flow; product-create feature paths.                                                |
| P0-09 Catalog details/edit/quick edit   | Real product/variant detail and supported edits, price/availability/archive validation, query and permission scope, canonical stock and pricing, version/conflict refusal. Orders retain historic snapshots. Unsupported edit action stays hidden.                                                                                                       | Existing catalog read, confirmed backend support; catalog-edit-specific API/client/UI paths; archive policy before exposing.             |
| P0-10 Inventory stock list/history      | Complete private Stock and History responsive route, literal available/reserved/on-hand, exact filters/date/cursor and reason privacy; stable keyset performance and scope/refusal wiping. No fabricated aggregate or historical balance.                                                                                                                | Finish #82; #81 index and tested history candidate; inventory read/history owner.                                                        |
| P0-11 Signed stock adjustment           | Real Adjust Stock dialog/route, signed nonzero integer, required non-contact reason and stock constraints; authoritative stock snapshot and preview clearly not server CAS, exact immutable idempotency, explicit retry/reconcile and history refresh after confirmation. Prove same/different-scope, denial and stale callbacks; reject direct bypass.  | P0-01/P0-10, #62, open #86 adjustment client/draft/dialog; own adjustment files only.                                                    |
| P0-12 Order-linked payment/refund       | Record partial/advance/manual/COD payment and refundable balance as append-only ledger. Method, reference, actor/time and appropriate optional proof. Refund, validation, reconciliation and no payment inferred from share. UI and DB tests for double-submit, overpayment and permission boundaries.                                                   | #58/#73/#75; decide overpayment/COD/proof policy; payment ledger and settlement-specific paths.                                          |
| P0-13 Invoice creation and record       | From real order or permitted manual source, canonical invoice number, business/tax/customer and line snapshots, integer amounts, immutable/revision policy, dates, history and remaining balance. Authorized PDF preview/download, private storage, no fake invoice. Test cross-tenant and concurrent numbering.                                         | P0-02, P0-12 and invoice/GST policy; invoices-specific API/contract/client/UI/private PDF adapter.                                       |
| P0-14 Invoice/payment sharing           | Explicitly preview channel-compatible PDF or private link/text, expiry and authorization, send only on seller action; delivery/status/error/retry separate from paid. No gateway or live sending during tests.                                                                                                                                           | P0-13/P0-15/P0-16; invoice-share adapter, no duplicate outbound provider implementation.                                                 |
| P0-15 Inbox receive and workspace       | Real verified event → durable receipt → projection → authorized HTTP → actual conversation/list/message UI; four filters, search, unread/Needs Action, resolve/reopen, divider customer panel and mobile parity. Dedup, wrong-tenant, reconnect, loading/empty/error tests.                                                                              | Existing #32/#35/#36; inbox receive/read-specific owner.                                                                                 |
| P0-16 WhatsApp connect/reply/retry      | Authorized channel connect readiness and reconnect, server-verified webhook, supported message-window/approved-template policy, explicit retry after failure without duplicate send; mounted composer and delivery state only from provider. Synthetic provider integration tests.                                                                       | Existing #39, P0-15; WhatsApp adapter and send/connect paths, shared outbox owner.                                                       |
| P0-17 Instagram connect/reply/retry     | Instagram Direct Login and server credential storage, signed ingestion and workspace mapping, supported replies, delivery/error/retry and disconnected UI; synthetic event-to-UI tests. No claim of real provider activation.                                                                                                                            | Existing #48/P0-15; Instagram adapter-specific paths; shared outbox integration owner.                                                   |
| P0-18 Customers workspace/profile       | Tenant-scoped list/search, profile, contact fields only where authorized, tags, recent orders, actual totals and explicit missing data, responsive profile navigation. No customer-level outstanding balance.                                                                                                                                            | #52/#77 and order/customer read contracts; customers read/profile/tag paths.                                                             |
| P0-19 Customer privacy controls         | Authorized correction/erasure request and impact preview; verify transactional consequences, retention/redaction policy, audit and cache wipe; history preserves legally permitted nonpersonal snapshots only. Never run live erasure in tests.                                                                                                          | Policy decision, #52/#80; customer privacy-specific service/route/UI.                                                                    |
| P0-20 Business settings                 | Business identity, currency/INR and basic GST config with actual persisted values, validated forms, settings role checks, conflict/error states; existing workspace creation/onboarding remains intact. Actual changed currency must not imply unsupported commerce.                                                                                     | Workspace settings-specific paths; currency and invoice contract owner review.                                                           |
| P0-21 Workspace/team authorization      | Actual onboarding/workspace switching, account security and membership permission lifecycle necessary for safe launch; invitation/management features only if supported. Verify active session + exact membership, demotion/removal and navigation/refusal parity.                                                                                       | Existing #15/#29; auth/workspace membership and account-specific owner, no feature-level cache rewrites.                                 |
| P0-22 Text AI seller copilot            | Provider-neutral approved adapter + draft proposal path, scoped catalog/price/stock context, seller-review/edit/deny, safe handoff, auditing and refusal. No external execution, live provider key or fake state.                                                                                                                                        | #47/#66, P0-02/P0-15/P0-18 data contracts; AI proposal/copilot UI-specific paths.                                                        |
| P0-23 Opt-in automatic AI replies       | Workspace opt-in off by default, approved provider and channel permissions, explicit stop, safe handoff and audit; prompt/context injection, privacy and refusal tests; actual send only if separately authorized post-readiness.                                                                                                                        | P0-16/P0-17/P0-22; policy and approved providers; AI reply orchestration separate from outbox.                                           |
| P0-24 Customer-confirmed AI order       | Explicit customer confirmation evidence, validated order draft, current server facts, actor/session authorization, idempotent write and review/handoff rules; never mark paid or confirmed by model assertion.                                                                                                                                           | P0-02/P0-04/P0-22/P0-23 and seller approval policy; AI order adapter not new order service.                                              |
| P0-25 Operations/readiness              | Structured dead-receipt metrics, private observability/audit, security and dependency review, configuration checks, synthetic restart/retry and cross-tenant tests, verified provider readiness checklist. Real readiness is separate owner authorization; do not use credentials or change production.                                                  | Can implement independently now; observability/docs/diagnostic adapters, shared startup owner.                                           |
| P0-26 Release acceptance                | Confirm minimum launch dashboard metrics with owner (no fake totals), integrated customer→order→invoice→payment→fulfilment and channels/AI staging-like synthetic tests, mobile/web/narrow/native accessibility, migration compatibility and release rollback plan.                                                                                      | All P0 flows; dedicated E2E/QA owner; no deployment or gate activation.                                                                  |

## 4. P1 module PR plan

P1 can be implemented independently where dependencies exist, but it must not steal a P0 route
or bypass unresolved policy. Team membership needed for safe P0 authorization is separate from
P1 collaboration depth. Confirm minimum dashboard scope before building P0 analytics.

| ID / flow                                      | Complete deliverable and acceptance                                                                                                                                                                                  | Dependency / ownership                                                                    |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| P1-01 Basic automations/reminders              | Supported trigger/action rules, preview/validation and workspace opt-in, idempotent execution, pause/run history and errors; verified same-workspace effects only. No visual builder or campaigns.                   | Stable P0 contracts; automations-specific service/UI.                                     |
| P1-02 Team collaboration                       | Assignment/team selection, private internal notes and activity audit, role checks and assignment lifecycle; no private note travels through outbound send.                                                           | P0-15/P0-21; collaboration-specific inbox API/client/UI.                                  |
| P1-03 Advanced inbox filters                   | Supported secondary filters for channel, assignee, label, priority and dates; preserve four main filters, query/pagination correctness, no data leakage.                                                             | P0-15/P1-02; inbox filter-specific files, inbox route owner integration.                  |
| P1-04 Quick replies/templates and attachments  | Supported quick reply management, approved template distinction, private media preview/upload/download/removal with validated limits, send failure states. Provider-specific supported actions only; no voice agent. | P0-16/P0-17, private storage and applicable provider activation; media/template features. |
| P1-05 Low-stock alerts                         | Authoritative threshold policy and stock evaluation, deduped notification/reminder, snooze/read state as supported, no fabricated stock summary or alert.                                                            | P0-10/P0-11; alert-specific service and inventory UI integration.                         |
| P1-06 Overview and reports                     | Owner-approved metrics, date/timezone/currency and filter definitions, server aggregates, correct totals/zero/empty/error with tenant security; export only if authorized. Mobile/web parity.                        | P0-02/P0-10/P0-12/P0-13, confirmed metrics; analytics-specific paths.                     |
| P1-07 UPI links                                | Server-validated order/invoice-derived payable link, explicit share, format/expiry and error tests, manual recording separate; no proofless payment confirmation or financial transaction.                           | P0-12/P0-13/P0-14; UPI link-specific files.                                               |
| P1-08 Customer segmentation                    | Supported tag/segment rules, tenant-scoped search, actual counts and safe export, no outstanding balance or campaigns.                                                                                               | P0-18/P0-19; segmentation-specific paths.                                                 |
| P1-09 Notifications/preferences/business hours | Persisted notification/inbox/hour settings with authorization, explicit delivery/quiet-hour behavior, accessible settings UI and synthetic policy tests.                                                             | P0-20/P0-21, P1-01; preferences-specific paths.                                           |
| P1-10 Messenger                                | Provider capability and activation confirmed first; connect/receive/reply/retry with same tenant-safe inbox and explicit unsupported states.                                                                         | P0-15/P0-16/P0-17; Messenger adapter-specific paths.                                      |
| P1-11 Subscription/billing settings proposal   | Decide product entitlement and subscription behavior before implementing actual controls; separate seller-to-customer invoice billing. Test plan authorization if approved, no real payments.                        | Owner decision; existing entitlements/plan and subscription-specific UI.                  |

### Later / explicitly not launch scope

- Voice and audio agent features: separate provider/privacy/accessibility and cost approval.
- Advanced external, Muse, MCP and other integrations: independently approve capabilities,
  data scopes, authorization and failure handling.
- P2/out of scope: visual automation builder, campaigns, marketplace sync, full accounting and
  GST filing, warehouse/multi-location inventory, advanced shipping/accounting integration,
  payment gateway/Razorpay. Do not implement merely because a mockup suggests it.
- Excluded: customer-level outstanding balance. Retain order/invoice balances only.
- Live deployment, gate enablement, production provider onboarding, customer sends/data access,
  credential entry and spend are separately authorized actions, not roadmap PRs.

## 5. Parallel execution batches

Start with the highest-value independent flows and scale workers only when file boundaries are
confirmed. The goal is complete module flows, not arbitrary worker count. Twenty or more task
tabs may be useful when there are genuinely independent owners; use up to capacity, not 20–100
copies of shared-path work. Read-only design review, test harness/acceptance preparation and
security audits can proceed independently of write ownership.

1. **Now, distinct owners:** P0-01 capability, P0-02 manual order composition, P0-08 create
   product composition, P0-09 catalog quick edit, P0-10 (#82), P0-06 (#83), P0-11 stock
   adjustment composition, P0-12 payment gap audit/completion, P0-13 invoice contract/numbering
   and responsive feature work after policy, P0-15 inbox read/receive, P0-16 WhatsApp adapter,
   P0-17 Instagram adapter, P0-18 customer workspace, P0-20 business settings, P0-21 membership
   boundary audit, P0-22 AI draft-only copilot, P0-25 operational readiness, P0-26 synthetic
   end-to-end test design, plus independent read-only P0-03 and P0-19 policy/data review and P1
   contract/acceptance planning. Before assignment check whether an existing worker already
   owns the flow or a path collision exists. Blocked policy flows may prepare tests and design,
   not invent implementation requirements.
2. **After gates/contracts merge (default off):** mount remaining manual order/product/stock
   actions through the shared capability and reviewed route owner. Integrate P0-03/04/05/07
   when their requirements are validated. Run actual full workflows across clients and actual
   synthetic database; do not call production.
3. **After order/invoice and channel contracts settle:** complete P0-13/14 and P0-23/24 with
   scoped integration. Advance P1-01 through P1-11 only where requirements and dependencies
   allow. Review collision locks before every publication.
4. **At release candidate:** independent review and integrated P0-26 acceptance. Owner decides
   whether/when to activate any environment flag, connect providers or deploy; none of these
   is implied by merge.

Every two minutes during an active development window, inspect real worker/task status
(run/test/blocked/complete), live usage/capacity, latest commits, currently edited paths,
review/CI progress and stale base. Do not create repetitive check logs. Background checks are
at most twice per hour; notify only meaningful results or blockers. A tab open on a screen is not
evidence of active code work. Assign a free worker a nonoverlapping ready flow; if blocked,
record the exact dependency and continue other flows. Do not create duplicate tasks or repeatedly
restart a running test. Stop paid usage/credential prompts and never switch to paid execution
as an automatic workaround. Report real capacity and blockers.

## 6. Shared acceptance and merge checklist

Each flow PR must include its actual files, contract and route boundaries, relevant DB changes,
UI states and screenshots where available, dependency/feature-gate notes, test commands with
real exit codes, known limitations and applicable provider/policy decisions. If any part is
not mounted, tested or supported, label it accordingly, and do not say the full module is done.

- **Behavior:** happy path and meaningful errors, pending/loading, empty, disabled/access denied,
  stale scope, keyboard/touch, narrow layout and supported web/native parity. Approved design
  and existing theme/primitives, not a second UI stack.
- **Security/private data:** validated session, active workspace membership and exact permission
  at the API, queries tenant-scoped, no-store on private capability/search, cache and late
  callback isolation across user/session/workspace/member/permissions/opening. No credentials,
  personal/customer records or sensitive sample data in tests.
- **Commerce:** server authoritative integer money and snapshots, independent lifecycle states,
  transactions and version/conflict behavior where supported, durable idempotency and explicit
  same-key recovery for ambiguous writes. Capability booleans are not authorization; on explicit
  submit/retry refresh actual capability, validate positive flag and exact scope/currency, then
  verify the returned proof is current immediately before dispatch. No fabricated totals/balances,
  no automatic mutation retry, no automatic link→payment status.
- **Testing:** use actual repository scripts (standard lint, typecheck, relevant coverage, build
  and integration/E2E). For data/transaction/index changes require disposable synthetic real
  PostgreSQL CI; no production DB. For UI, demonstrate native and responsive web, report
  untested platforms. Passing summaries without a clean command exit are not clean passes.
- **Delivery:** start from verified current main, preserve working code, reconcile overlap
  with integration owner, review exact head, normal PR, never force-push/direct main. For every
  PR containing code changes request `@coderabbitai full review` on the new PR and track the
  actual review result (including skipped/rate limited). If CodeRabbit is unavailable or rate limited, have ChatGPT independently review the exact head;
  assign verified fixes to Wibey and re-review the corrected head. Resolve review findings and all
  required checks on the exact head; no paid review or gate bypass.
- **Status:** maintain [delivery-log.md](delivery-log.md) after verified merges. Distinguish
  assigned/active, isolated candidate and tests, open PR, merged, integrated acceptance, and
  released. A merge alone does not authorize a live gate or a deployment.

## 7. Decisions to resolve explicitly

Use the product spec and existing implemented contracts for confirmed behavior; where there is
an unresolved decision, do not assume one from sample UI values.

- Existing/new customer and guest/walk-in identity/retention/erasure; manual create currently
  uses an actual customer identity contract, not an invented placeholder.
- Stock held/confirmed rules, allowed edit/cancel/return/stock effects and variation archive
  semantics; verify current locked server semantics before changing them.
- Invoice numbering/revision, GST fields and billing settings, COD reconciliation and overpayment,
  optional private payment evidence.
- Which minimum dashboard metrics launch needs, and where analytics belongs.
- Meta readiness, supported channel capabilities and app review; model provider approval,
  opt-in reply/handoff, audit retention and seller approval for agent orders.
- No customer data, production actions or spend are needed to plan or test the above.
