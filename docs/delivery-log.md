# SellerDesk delivery log

Updated 2026-12-27 against [main at 3136415](https://github.com/Seller-Suite/sellerdesk/commit/3136415208e70d489006ba900e63d8316bf07d3f).
PR-1 through PR-6 refer to the [inbox roadmap](unified-inbox/09-pr-roadmap.md).
Product priorities and scope are in the [product roadmap](product-roadmap.md).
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
  cover workspace counts, Needs Action, duplicate echoes and retry eligibility. The independent
  PR-3 review cleared the changes and [seven CI jobs passed](https://github.com/Seller-Suite/sellerdesk/pull/32/checks).
- 2026-12-27 · [#34](https://github.com/Seller-Suite/sellerdesk/pull/34) · Added this delivery log.
- 2026-12-27 · [#37](https://github.com/Seller-Suite/sellerdesk/pull/37) · Stabilized the Expo
  social provider loading test.
- 2026-12-27 · Dependency updates, merged after their checks passed:
  [#31](https://github.com/Seller-Suite/sellerdesk/pull/31) development tooling group (11 updates),
  [#27](https://github.com/Seller-Suite/sellerdesk/pull/27) zod 4.6.7,
  [#25](https://github.com/Seller-Suite/sellerdesk/pull/25) ioredis 5.11.1,
  [#26](https://github.com/Seller-Suite/sellerdesk/pull/26) rate-limiter-flexible 11.9.0 and
  [#33](https://github.com/Seller-Suite/sellerdesk/pull/33) gradle/actions/setup-gradle 6.5.0.
- 2026-12-27 · [#35](https://github.com/Seller-Suite/sellerdesk/pull/35) · PR-4A received signed
  WhatsApp events and drained durable receipts (merge commit e6fd44b). 415 API tests, 94.63% branch
  coverage, 7/7 CI jobs.
- 2026-12-27 · [#36](https://github.com/Seller-Suite/sellerdesk/pull/36) · PR-4B mounted
  conversation reads and management routes (merge commit 3136415). 453 API tests, 94.76% branch
  coverage, 7/7 CI jobs. Test counts and coverage are owner-reported; the 7/7 CI result was
  re-checked on the pull requests. CodeRabbit reviewed #35 and #36 earlier; its latest automatic
  reviews were skipped, so no new CodeRabbit review is claimed.

End-to-end receipt through the UI remains unverified and incomplete. Receipt is not yet live:
the structured dead-receipt metrics and real provider readiness below must land first.

## Closed without merging

- [#23](https://github.com/Seller-Suite/sellerdesk/pull/23) · Closed 2026-12-27. The Expo
  compatible-patches group bump contained dependency versions incompatible with the installed
  Expo SDK.

## In progress

- **PR-4C** — Display received conversations and messages in the inbox UI. The work is preserved
  in a separate checkout and is not yet published to GitHub or open as a pull request. It has not
  been rebuilt or changed in the documentation checkpoint. Nothing here claims it is merged.

Once PR-4C is published, test a signed event through persistence, HTTP and the UI. Replay it to
check for duplicates and confirm that another workspace cannot read the message.

## Planned

Priorities follow the [product roadmap](product-roadmap.md): order management is the primary
product, and the inbox is an input to it. Pending after PR-4C, in this order:

1. **PR-5** — Connect WhatsApp, send messages and handle retries. Recover the canonical payload
   hash after late failures and guard manual retries of abandoned sends against duplicate delivery.
2. **PR-6** — Implement Instagram Direct Login and direct messaging.
3. **Order foundations** — Customers, catalog and variants, orders, stock reservation and the
   payment ledger, with tenant scoping, transactional idempotency and snapshots.
4. **Text AI agent** — Provider-independent adapters, per-seller business context, seller copilot
   and opt-in automatic customer replies.

Before any live intake:

- Add structured dead-receipt metrics.
- Verify real provider readiness (webhook verification, permissions, capabilities, app review).
- No real customer sends, production access, personal or company credentials, secrets or payments
  are used until these are done and the owner approves.

Broader P0 areas not listed above (invoices and payments, reporting, settings and team access,
plans and administration, security and release readiness) stay to be verified against merged code
and tests before coverage is reported.

## Deferred

- **Android:** passed on the checked feature and dependency heads. **iOS:** the run was
  cancelled, which is not a pass. No iOS pass is recorded. Rerun iOS separately.
- Messenger is P1 pending provider activation. Attachments and history await private storage
  and applicable provider activation.
- Voice and audio agent features, and advanced external, Muse, MCP and integration features, are
  later (see the product roadmap).

## Keeping this log current

At each verified PR milestone, append or update the dated entry with its PR link, merged scope,
checks and remaining gaps. Reconcile parallel changes against main before marking work merged.
