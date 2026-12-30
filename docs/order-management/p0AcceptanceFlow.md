# P0 independent integrated acceptance flow

Owner test: [`apps/api/__tests__/db/p0AcceptanceFlow.test.ts`](../../apps/api/__tests__/db/p0AcceptanceFlow.test.ts).
Tested against merged commit `6221230b8710d3a524f92f5a7108c9f1e4cf0a7d` with no source, fixture or config change.
`6221230` was an ancestor of main, not main itself, when this ran: GitHub reported `f4f7f3f` and the local `origin/main` ref was `61df760` (three commits ahead, adding inventory history and stock-adjust UI). Re-run this file on a newer head before relying on it there.

## What it proves

One synthetic seller workspace is driven end to end through the real routes and services over a
real Postgres, using the typed Hono RPC client (`hc<AppType>`) wired in-process. Order step,
detail/list, customer picker, ledger/history and restock response bodies are checked against shared
contracts at key steps; product create checks the product and variant ID shape, and selected other
endpoints check status, persisted effects and scoped privacy. Workspace membership uses the
production `createWorkspacesDependencies` lookup, so a removed member is stopped exactly as in
production. Only the Better Auth session is replaced, by an `x-test-user` header.

| Area              | Cases                                                                                                                                                                                                                                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Delivered journey | Catalog create, stock adjust, customer picker, create, confirm, advance payment, process, pack, ship, deliver, balance payment, return request, approve, receive, partial restock, close, admin refund. The four states are asserted after every step.                                                                  |
| Cancelled journey | Cancel refused while packed, allowed after unpack, reservation released once, advance retained, no collectable balance, no new payment, refund by admin only.                                                                                                                                                           |
| Duplicates        | Create replay (200), same key with another body (409), missing or malformed key (422), five parallel creates, five parallel confirms, repeated and parallel payments, overpayment race with two keys, stale pack (409), restock replay, conflict and excess.                                                            |
| Authentication    | 401 on the 18 listed reads and writes with no session; the five snapshotted tables are unchanged.                                                                                                                                                                                                                       |
| Tenancy           | 404 for a member of another workspace on the 12 listed routes. Foreign order, customer and variant ids are nonexistent from a workspace of its own. Removed member gets 404.                                                                                                                                            |
| Authorization     | The agent role cannot refund, create products or adjust stock; the admin can.                                                                                                                                                                                                                                           |
| Gates             | Order, payment, picker and catalog writes answer 503 while off; reads still work; the two gates stay independent.                                                                                                                                                                                                       |
| Privacy           | Selected agent-visible responses exclude tenant, idempotency, actor or cost keys except the documented recorder member ID; tested reads exclude payment evidence; picker shows the last four digits only; erased customers are hidden; malformed ids look like missing ids; tested picker/history reads are `no-store`. |

The refusal checks compare `worldSnapshot` before and after, covering orders, order items, product
variants, stock movements and order payment entries, not every database table.

## Run it

It is in the real-Postgres suite and is excluded from the default `pnpm test:api` run.

```bash
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/postgres
pnpm --filter @repo/api test:db -- __tests__/db/p0AcceptanceFlow.test.ts
```

The harness refuses a non-loopback URL and creates and drops its own database per run.

## Real gaps and blocked paths

These are reported, not mocked.

1. **No customer create route.** The API only searches customers (`order-customers/search`). The
   test inserts the synthetic customer into the table. Customer create over HTTP is untested.
2. **No UI-to-real-database acceptance.** The order actions panel and hooks in `packages/orders`
   and `apps/expo` are tested with mocked transport. No package depends on both the UI and the
   database harness, so a real UI-to-Postgres test needs a dependency or config change that this
   change does not make. The write UI also depends on the separate write-capability gate.
3. **`@repo/api-client` is not driven against Postgres** for the same reason. The test uses the
   same `hc<AppType>` transport the client wraps, not the client's own helpers.
4. **The real Better Auth session is not exercised.** Session identity is a test header. Session
   and cookie behaviour is covered by the auth tests, not here.
5. **Out of the base, so untested:** invoices and PDFs, inbox-to-order creation with a real
   conversation, and the text AI agent.
6. **Return-to-origin and return reject** are covered by existing suites; this file covers the
   delivered-then-returned path only.
