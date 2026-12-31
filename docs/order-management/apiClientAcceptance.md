# Typed API client to real route to real Postgres acceptance

Owner test: [`apps/api/__tests__/db/apiClientAcceptance.test.ts`](../../apps/api/__tests__/db/apiClientAcceptance.test.ts).
Harness: [`apps/api/__tests__/utils/apiClientHarness.ts`](../../apps/api/__tests__/utils/apiClientHarness.ts).
Tested on main `7450519c5707d417a832a4193c3e5fa8484d682a` (which includes the separate stock-adjustment gate from #100) with no production source, fixture, config or dependency change.

It addresses gap 3 of [`p0AcceptanceFlow.md`](p0AcceptanceFlow.md): that suite drives `hc<AppType>` directly, so the
`@repo/api-client` wrappers were never run against a database. This suite calls the real wrapper functions
(`createProduct`, `adjustStock`, `createOrder`, `confirmOrder`, `recordOrderPayment`, `getOrderDetail`, `listOrders`,
`getStockHistory`, and the rest of the order, catalog, customer, workspace and capability wrappers) through the real
`createApiClient`, with its native cookie transport and order-contract `Accept` header, into the real composed Hono app
in process, over a real Postgres. No socket is opened and no provider, payment or message send is involved.

## What it proves

- Wrapper outputs are the typed, schema-parsed values the wrappers return; refusals surface as `ApiError` with the
  server's status and code.
- Reads: workspace list, write capabilities per role and per gate, catalog products and variants with stock, customer
  picker and directory (masked phone and email), order list, search, detail and payment history, stock history.
- Lifecycle: product and stock seeded through the wrappers, then create, confirm, advance and balance payments, process,
  pack, ship, deliver, return request, approve, receive, partial restock, close, admin refund, with the four states
  asserted after every step and stock checked straight from the table. A cancelled path, return to origin (fulfilment status `rto`, order status unchanged, read back through `getOrderDetail`) and a rejected
  return.
- Idempotency: replayed and conflicting product, stock-adjustment, order and payment keys (`replayed` flag, 409 code),
  five parallel creates, confirms and payments, an overpayment race, a stale pack version, restock replay, conflict and
  excess. An invalid key is refused by the wrapper before any request is sent.
- Three independent write gates, each chosen explicitly by the harness (`orders`, `catalog` for product create, and
  `stock` for stock adjustment, wired to both the product routes and the workspace capability): a table of the four
  single-gate configurations checks the capability each one advertises. The product-only, stock-only and orders-only
  cases then drive the real wrappers. With only the catalog gate on, `adjustStock` answers 503 `service_unavailable` and
  writes nothing, and `canAdjustStock` stays false. With only the stock gate on, `createProduct` answers 503 and writes
  nothing, `canCreateProduct` stays false, and a stock adjustment (and its replay) succeeds. An agent role is still
  refused (403, no `canAdjustStock`) with the stock gate open. Stock adjustment is never inferred from the catalog gate,
  or the reverse. The "zero writes" snapshot now also covers the product-create and stock-adjustment idempotency
  tables and audit events.
- Refusals: no session (401, session hook called), another workspace (404, no id or customer data in the error),
  another workspace's ids from inside a workspace of its own, agent role (403), removed member (404), all three write gates
  off (503) while reads still work, malformed order id equal to a missing one. The no-session, other-workspace, own-workspace
  foreign-id, agent-role, removed-member, gates-off and packed-cancel cases compare a snapshot, taken with the shared `snapshotWorld` helper in the harness (orders, order counters, order items, variants, products, the four catalog variant-detail tables for option names, option values, variant details and variant options, stock movements, payment entries, both idempotency-key tables and audit events), before and after. The malformed-id case, the journey's
  overpayment and late-payment refusals and the pre-receive restock refusal assert the error (and, for restock, the
  stock movements) but not a full snapshot.

Deliberate mutations were checked once and reverted: a wrapper reporting every create as new, a membership lookup that
ignores the requested workspace (each failed one case), the stock route gate taken from the catalog gate, and the
`canAdjustStock` capability taken from the catalog gate (each failed the gate cases).

## Rollback and refusal acceptance

Owner test: [`apiClientRollbackAcceptance.test.ts`](../../apps/api/__tests__/db/apiClientRollbackAcceptance.test.ts)
(same harness, own cases). Each case makes a write fail on purpose through the real wrappers, then checks a full
snapshot (the shared `snapshotWorld` helper in the harness (orders, order counters, order items, variants, products, the four catalog variant-detail tables for option names, option values, variant details and variant options, stock movements, payment entries, both idempotency-key tables and audit events)) is unchanged, that the refused key was not burned, and that the corrected retry succeeds exactly once.

- Confirm with one of two lines short: 422 naming only that line, nothing reserved, status still new; after a stock
  top-up through the stock wrapper the same confirm reserves both lines once, and a repeat writes nothing.
- Overpayment and refund above the net paid: 422 on `amountMinor`, no ledger row; the same keys then record the corrected
  amounts once. For payments only, the corrected key then replays as a replay and the refused body under that
  now-bound key is a 409; the refund case asserts the refusal, no write and the corrected retry, not a refund replay.
- Order create whose second line is another workspace's variant: 422, no order, no sequence consumed; a zero quantity
  never leaves the client; the same key corrected creates order sequence 1.
- Stock removal below the reservation: 409 `stock_conflict`, no movement or key row, stock history unchanged; the same key
  with a smaller removal applies once; with the stock gate off the 503 gate answers first.
- Two-variant product whose second SKU is taken: 409 `sku_conflict`, no product, no first variant, no key; the same key
  with a free SKU creates it once.
- Two-line restock where one line exceeds what was deducted: 422, neither line restocked; the valid restock then writes
  each line once.
- Stale pack and stale unpack: 409 `order_version_conflict` with zero writes, then the current version unpacks and an
  identical repeat is a no-write replay.

Not repeated here because it is already asserted: cross-tenant and no-session refusals and the three-gate behaviour
(`apiClientAcceptance.test.ts`), service-level confirm, ledger and create rollbacks (`orderConfirm`, `orderPayments`,
`orderCreate`, `productManagementCreate`), and the route-level wrong-state, stale-version and restock refusals
(`orderFulfilApp`, `stockAdjustOrderApp`, `paymentSettlementFlow`). What is new: through the typed wrappers, the confirm, payment,
order-create, stock, product and stale-unpack cases above (multi-line confirm and multi-variant product rollback already
exist at service and route level, and the wrapper adds error mapping, response parsing and key handling); and multi-line
restock atomicity, which no existing DB test covers at any level (they all use one-line orders). Overpayment is guarded by a database
constraint, so a mutation check of it would need a schema change and was not made; the other four guards were mutated
once each (confirm stock check, below-reserved bound, restock excess check, order version guard) and reverted.

## Run it

```bash
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
pnpm --filter @repo/api test:db -- __tests__/db/apiClientAcceptance.test.ts
```

The harness refuses a non-loopback URL, and creates and drops its own database per run. It sits in the real-Postgres
suite, so the default `pnpm test:api` run excludes it.

## Staged limits (reported, not mocked)

1. **Relative import of the client source (test-only, deferred for a root decision).** `AGENTS.md` bars importing
   another package's private internals by relative path, and this suite does exactly that in test code. No acyclic
   public entry exists today: `@repo/api-client` exports only its index, which includes the React provider, and
   `@repo/api-client` already depends on `@repo/api` (type-only `AppType`), so adding `@repo/api-client` to `apps/api`
   would make the workspace graph cyclic. For the same reason a new subpath export would not remove the cycle. The suite
   therefore imports individual wrapper modules (never the index), the client's `@repo/api` import stays type-only, and
   no manifest, lockfile, config or runtime code changes. Alternatives for a decision, each a manifest or config
   change: (a) keep this documented test-only exception; (b) host the suite in `packages/api-client/__tests__`, which
   already depends on `@repo/api`, adding devDependencies on `@repo/database`, `drizzle-orm` and the Postgres driver and
   moving the database fixtures out of `apps/api/__tests__/utils` into a shared test-only package that depends only on
   `@repo/database` and `@repo/contracts`.
2. **Not covered by this suite:** the package index and `ApiClientProvider`, the React hooks and screens in
   `packages/orders` and `apps/expo`, browser cookie mode (`usesBrowserCookies: true`), and the member-management and
   workspace-create wrappers.
3. **No customer create route**, so the synthetic customer is inserted into the table, as in the existing suite.
4. **The Better Auth session is replaced** by a cookie (`sd_test_session=<userId>`) read by a stand-in session reader.
   The real membership lookup and workspace routes are production code.
5. **Route wiring is repeated**, not shared with `p0AcceptanceFlow.test.ts`: that file keeps its composition private and
   was not edited. Keep the two in step if routes are added.
6. Invoices and PDFs, inbox-to-order creation and the text AI agent are not in this base and are untested.
