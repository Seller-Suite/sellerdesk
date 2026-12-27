# SellerDesk delivery log

Updated 2026-12-27 against [main at 12f2846](https://github.com/Seller-Suite/sellerdesk/commit/12f2846c594591efedc5b6d01c4b74f67fe5669d).
PR-1 through PR-6 refer to the [inbox roadmap](unified-inbox/09-pr-roadmap.md).
Numbered links refer to GitHub pull requests.

**Merged** means verified on main. **In progress** means active work awaiting merge and tests.
**Planned** means scope awaiting verification. **Deferred** means intentionally postponed.

## Merged

- 2026-12-05 · [#15](https://github.com/Seller-Suite/sellerdesk/pull/15) · PR-1 added workspaces,
  tenant boundaries, audit events and a database test harness.
- 2026-12-08 · [#29](https://github.com/Seller-Suite/sellerdesk/pull/29) · PR-2 added the app shell,
  shared UI kit and client policies.
- 2026-12-20 · [#30](https://github.com/Seller-Suite/sellerdesk/pull/30) · Added the first-time
  Unified Inbox screen, channel cards and global header.
- 2026-12-27 · [#32](https://github.com/Seller-Suite/sellerdesk/pull/32) · PR-3 added inbox data
  rules and conversation projections. Contract, unit and [database tests](../apps/api/__tests__/db/inbox.test.ts)
  cover workspace counts, Needs Action, duplicate echoes and retry eligibility.

The latest independent PR-3 review cleared the changes and [seven CI jobs passed](https://github.com/Seller-Suite/sellerdesk/pull/32/checks).
End-to-end receipt through webhooks and HTTP remains unverified and incomplete.

## In progress

Three receive-only tracks are running in parallel.

- **PR-4A** — Verify webhook signatures and ingest provider events idempotently.
- **PR-4B** — Expose workspace-scoped inbox reads through the HTTP router.
- **PR-4C** — Display received conversations and messages in the inbox UI.

After integration, test a signed event through persistence, HTTP and the UI. Replay it to check
for duplicates and confirm that another workspace cannot read the message.

## Planned

- **PR-5** — Connect WhatsApp, send messages and handle retries. Recover the canonical payload
  hash after late failures and guard manual retries of abandoned sends against duplicate delivery.
- **PR-6** — Implement Instagram Direct Login and direct messaging.
- **Broader P0** — Audit customers and leads, catalog and inventory, orders and fulfillment,
  invoices and payments, reporting, settings and team access, plans and administration, security
  and release readiness. Verify each area against merged code and tests before reporting coverage.

## Deferred

- The owner deferred Android and iOS verification. Resolve the Android Gradle dependency issue
  and rerun Android separately. Neither native platform has a recorded pass here.
- Messenger is P1 pending provider activation. Attachments and history await private storage
  and applicable provider activation.

## Keeping this log current

At each verified PR milestone, append or update the dated entry with its PR link, merged scope,
checks and remaining gaps. Reconcile parallel changes against main before marking work merged.
