# SellerDesk product roadmap and spec

Recorded 2026-12-27 against [main at 3136415](https://github.com/Seller-Suite/sellerdesk/commit/3136415208e70d489006ba900e63d8316bf07d3f).
Status of delivered work is in the [delivery log](delivery-log.md). Inbox detail is in
[docs/unified-inbox](unified-inbox/09-pr-roadmap.md). This file records current product
decisions and priorities; it is a concise spec, not a schema or design.

## 1. Product direction

Order management is the primary product. The inbox is an input to orders: it receives
conversations and lets a seller or the text agent turn them into orders. The journey stays
Conversation → Customer → Order → Invoice → Payment → Fulfilment, but orders are the system of
record the seller operates from every day, with or without a chat.

Existing Figma designs remain the visual reference. This roadmap does not redesign any screen.
Mockups are references, not specifications of supported capability. AGENTS.md §1 and §6 carry
the same product scope.

## 2. P0: order management

- **Order creation:** manual orders and orders linked to a chat conversation, through one shared
  workflow. Customers, catalog and variants support both.
- **Stock:** reservation when an order is held or confirmed, with edits and cancellation releasing
  stock exactly once. Concurrent updates must not oversell or double-deduct.
- **Payment ledger:** an append-only record of payments and refunds. It supports partial and
  advance payments, cash on delivery (COD) and manual evidence (method, reference, time, actor,
  optional proof). Sharing an invoice or a payment link never marks an order paid.
- **Fulfilment:** packing, tracking, returns and return-to-origin (RTO). Stock returns to
  inventory only through an explicit restock action, never as a silent side effect.
- **Independent states:** order, payment, fulfilment and return each have their own state and
  allowed transitions. One state never implies another. Allowed transitions and stock effects are
  defined before implementation.
- **Tenant scoping:** every record and query is workspace-scoped and cross-workspace access fails.
- **Transactional idempotency:** order creation, confirmation, stock changes, payments and
  cancellation run in transactions and tolerate retries without duplicate effects.
- **Snapshots:** order items keep the name, price, discount and tax at the time of sale, so
  catalog edits do not rewrite history. The server computes canonical totals in integer minor
  units.
- **Mobile-first action queues:** orders needing action (to confirm, to pack, to ship, awaiting
  payment, returns) are the working surface, equivalent in capability on mobile and web.

Customer-level outstanding balance stays excluded. Order and invoice remaining amounts stay.

## 3. P0: channels (minimum reliable)

WhatsApp and Instagram connect, receive and reply, built through the `metaNative` adapter behind
the `InboxProvider` port. "Minimum reliable" means verified webhooks, idempotent ingestion,
retry-safe sending and explicit failure states, not breadth of channel features. Meta
messaging-window and template rules are enforced server-side.

Before any live intake: structured dead-receipt metrics and real provider readiness checks are
required. Until then there are no real customer sends, no production access, no personal or
company credentials, no secrets and no payments.

## 4. P0: text AI agent

The text agent is core. Voice and audio are later.

- **Provider independence:** adapters for local and hosted models behind one interface. No
  feature depends on a single vendor. Any provider must be approved for use.
- **Isolated business context:** each seller's catalog, policies and history are scoped to that
  workspace. No cross-seller context, memory or training data.
- **Seller copilot:** suggests replies and order drafts to the seller, who decides.
- **Automatic customer replies:** opt-in per workspace, off by default, with a seller-visible way
  to turn them off.
- **Live data:** stock and price come from the current catalog at answer time, not from cached
  model memory.
- **Order creation:** the agent may create an order only from a validated payload that the
  customer has explicitly confirmed. The server revalidates items, stock and totals.
- **Safe handoff:** unclear, sensitive, disputed or out-of-policy requests go to a human with the
  conversation context. The agent does not invent policy.
- **Audit:** every agent reply, tool call and created order is recorded with its inputs, the
  actor and the outcome.
- **Never fake state:** the agent must not state that an order is confirmed or an amount paid
  unless the server records it. There is no silent fallback to a "paid" state.

## 5. Later

Voice and audio agent features. Advanced external, Muse, MCP and integration features. Other
AGENTS.md P2 items stay out of scope: campaigns, marketplace sync, full accounting and GST filing,
warehouse inventory and payment gateway integration.

## 6. Order of work

1. PR-4C inbox UI for received conversations. Preserved in a separate checkout and not yet
   published.
2. PR-5 WhatsApp connect, send and retry.
3. PR-6 Instagram Direct Login and direct messaging.
4. Order foundations: customers, catalog and variants, orders, stock reservation, payment ledger.
5. Text AI agent.

Each step needs a verified milestone in the delivery log before it is reported as done.

## 7. Decisions still to confirm

- Stock reservation point (held versus confirmed) and policy when stock is insufficient.
- Allowed transitions and stock effects for order, payment, fulfilment and return states.
- COD collection and reconciliation rules, and the overpayment policy.
- Which model providers are approved for local and hosted agent adapters.
- Default agent reply scope, handoff triggers and the audit retention period.
- Whether agent order creation needs seller approval for some orders.
