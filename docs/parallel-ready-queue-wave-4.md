# Parallel ready queue — wave 4: product decisions

Checkpoint: actual main `e879d3db4827c155046aa8948061525677f997c9`; reverify current main before work.
Supplement to the [module roadmap](module-pr-roadmap.md), [Wave 2](parallel-ready-queue-wave-2.md)
and [Wave 3](parallel-ready-queue-wave-2.md#wave-3--complete-authoritative-workflows-and-integration-planned),
not a new product specification. These are **queued complete modules**, not active Wibey workers.
Every V1 choice below is a conservative **proposal, not an adopted decision**. Product/legal/provider
questions must be resolved before implementation of the affected behavior. A worker may prepare an
isolated synthetic evaluator or factual gap analysis only where genuinely independent and useful;
no fabricated defaults, placeholder UI, duplicate work or live actions.

## W43 Low-stock alerts (P1-05) — policy queued

**Existing:** `packages/contracts/src/orders/stock.ts` defines available stock as on-hand minus
reserved and exact movement application. `apps/expo/src/inventory/stockWorkspace/stockSummary.tsx`
explicitly labels partial loaded counts, not a full inventory aggregate. No threshold or alert state exists.

**Decide:** threshold per variant or workspace; available or physical quantity; inclusive boundary,
disabled/archived variants, crossing/re-arm/deduplication, recipients/read/snooze and retention.
**Suggested V1:** explicitly configured per-variant available-stock threshold, one internal alert on
downward crossing, clear/re-arm after recovery, no notification without configuration. No default enacted.

**Complete:** dedicated stock-alert contracts, API, typed client and responsive Inventory alert screen;
reuse canonical stock reads and movements (W07/W08/W21). Central migration and route owner;
actual current actor/tenant/permission, source-authoritative bounded counts, transactional dedupe,
real disposable-PG reserve/release/deduct/restock/adjust and race tests, narrow/wide keyboard/touch states,
empty/denied/retry/read history. No stock change, external send or live alert while gated.
Pure synthetic rule preparation only after threshold semantics are explicit.

## W44 Basic automations and reminders (P1-01) — policy queued

**Existing:** canonical order states, Inbox events, workspace timezone and idempotency patterns;
no rule engine, schedule or execution history.

**Decide:** first exact trigger/action, author and who can opt in/pause, timezone/DST/business hours,
late/missed execution, retries, dedupe, audit/retention. **Suggested V1:** one explicitly configured
internal reminder on a supported persisted event plus elapsed interval, disabled until opted in;
no automatic order, stock, payment or customer message. Specify its trigger before coding.

**Complete:** dedicated automation contracts/API/client and responsive rule setup, preview, pause and
run history; central scheduler/migration only after stable P0 contracts. Same-workspace current actor
and executor authority, atomic claim/effect, deterministic timing, pause-race/deduplication/retry/failure
real-PG tests, accessible UI with clear unsupported/error states. Synthetic clock/fixture evaluator may
be prepared independently after rule definition; no scheduled execution or outbound calls.

## W45 Reports and business analytics (P1-06) — policy queued

**Existing:** persisted orders and item snapshots, payment/refund ledger and
`summarizeLedger`/`remainingMinor` in `packages/contracts/src/orders/payments.ts`;
workspace timezone; no reports endpoint. W29 Overview owns setup/navigation only.

**Decide:** metrics, counted statuses, event timestamp, refund/cancel/tax/shipping treatment, currency,
date/timezone semantics, role visibility and export. **Suggested V1:** explicitly named counts of
orders created and amounts recorded as payments/refunds over a bounded workspace-local period,
separated by currency; not revenue, not customer balances. Confirm exact inclusion rules.

**Complete:** dedicated reports contracts, current-actor read-only API snapshot, typed no-store client
and accessible responsive report screen/table with filters, authoritative zero/no-data/error/refusal states.
Test real-PG cross-tenant/demotion, boundaries and DST, cancelled/refunded orders, different currencies,
stable totals and no cache leakage. No fabricated KPI, extrapolation, mixed-currency sum or export job
without separate approval. Prepare synthetic aggregate test matrix only after definitions agreed.

## W46 Notifications, preferences and business hours (P1-09) — policy queued

**Existing:** workspace timezone and explicitly coming-soon notification bell in
`apps/expo/src/shell/shellHeader.tsx`; Inbox change signals are not seller notification delivery.
No preference store, hours or notification inbox.

**Decide:** personal vs workspace settings, who may edit, delivery channels and opt-in defaults,
quiet hours vs urgency, overnight/DST/holiday semantics, read/unread, dedupe and retention.
**Suggested V1:** in-app notification inbox and explicitly configured per-user quiet hours;
no email/push/customer message. Confirm whether quiet hours delay or suppress and how business hours differ.

**Complete:** dedicated preference/notification contracts and service/API/client, responsive settings
and notification list, central shell integration through W31, W17/W28 setting boundaries and W44 scheduler
prerequisite. Versioned current actor writes, same-workspace scope, deterministic time tests,
real-PG concurrency/duplicate/read state, stale session/cache/refused/error/accessibility.
Pure hour evaluator possible only with explicit fixture rules; no default schedule or actual notification delivery.

## W47 Private attachments (P1-04 media, separate from W15 text) — preparation only; provider/policy queued

**Existing:** `packages/database/src/schema/inbox.ts` has message-attachment and upload tables;
`InboxProvider` has an optional download port. No storage adapter/routes. Unified Inbox Q3 intends private
S3-compatible R2; Q9 Instagram text-only pending provider proof; Q13 retention proposals;
Q14 scanning/forced-download proposal; Q27 residency and Q31 bucket privacy/CORS unresolved.

**Decide:** private bucket configuration, allowed MIME/size, TTL/access, scanner/preview/download policy,
orphan cleanup/retention/erasure, provider media capability. **Suggested V1:** bounded private
uploads/downloads with short-lived scoped access; forced attachment download, no inline preview or
outbound media until scanner and provider policy verified. No public URL fallback.

**Complete:** independent in-memory fake storage and typed attachment API/client/tray; current actor/tenant,
strict MIME/byte limits, signed URL scope/expiry, allowlist/SSRF protections, one-use consumption, durable
upload receipt and cleanup, real disposable-PG and local fake tests, narrow/wide progress/abort/retry/refusal.
Central route/migration and Inbox composition owner; no real bucket, credentials, user files, network or
provider send. Policy-neutral synthetic adapter/negative tests may be staged if distinct from existing
storage work, not claimed live.

## W48 UPI payable quote and explicit invoice/payment sharing (P1-07, P0-14) — owner/legal queued

**Existing:** UPI is a payment-method label; `remainingMinor()` is an order-only value from recorded
ledger. Invoice candidate is staged/legal-held; no payee setup, payment-link/QR, gateway or verified
payment confirmation.

**Decide:** verified merchant payee and authority, INR applicability, amount/version/expiry and stale or
partial settlement, order/invoice reference and private link access/retention, channel share policy;
legal/payment provider requirements. **Suggested V1:** read-only current payable quote and explicit
seller-reviewed text/link preview, rejected on stale amount or ineligible state. Never infer paid from
click/scan/send. No real VPA or payment link until policy is approved.

**Complete:** after W09 settlement, W10 invoice and canonical Inbox/share integration, dedicated strict
payable quote contracts/API/client and responsive preview; current order actor/version and ledger proof,
URI/input validation, real-PG concurrent payment/refund/cancellation/non-INR/duplicate tests and stale
callbacks; explicit share/delivery evidence separate from recorded payment. Only synthetic format
validation after approved format; no payment gateway, actual payment, external share, live provider or legal assumption.

## W49 Messenger (P1-10) — provider queued, no implementation now

**Existing:** Unified Inbox D35/D66/Q44 explicitly defer Messenger post-launch; current card is coming soon,
channel enum and provider routes only WhatsApp/Instagram; no Messenger entitlement or App Review.

**Decide:** post-launch priority, actual Meta capability, Page ownership/authorization, App Review,
permissions, consent/retention and supported receive/reply/media policy. **Suggested V1:** after provider
approval, narrow Page connect and text receive/reply only if supported by verified official contracts;
no unverified history/media imports.

**Complete:** provider-specific adapter, contracts/schema, typed connect/read/reply/recovery UI and canonical
Inbox integration; exact channel/actor identity, signed synthetic documented provider fixtures, bounded dedupe,
cross-tenant/refusal/unknown retry tests and real disposable-PG receipt/outbox evidence. Separate default-off gate.
Factual port readiness review can precede policy; never guess webhook formats, enum entitlement, provider permission,
network or credentials.

## Dispatch and evidence

Sequence selected modules only when their owner decisions and previous-wave prerequisites are confirmed.
Reuse current worktrees/artifacts and reserve dedicated module paths; central owners alone change shared
route/exports, startup, shell and migration journal. All code PRs use exact independent review,
`@coderabbitai full review` once, pinned dependencies (install only on ChatGPT cloud), fresh required CI,
ordinary nonforce merge. All writes, real provider actions, production migrations, deployments, spend
and legal/payment/retention policies remain held. Report actual worker count and exact evidence separately
from this queue; no artificial tabs or micro-test replacements.
