# Order editing (P0-05): policy evidence and decision request

Status: **blocked on product decisions; no edit capability is implemented.** Recorded against main at
`eeef22e`. This note holds the evidence, the exact decisions needed, a design to build once they are
made, and a test matrix. It adds no route, migration, contract or UI, and changes no state semantics.

## 1. Why nothing is implemented

The roadmap ([P0-05](../module-pr-roadmap.md)) asks for "eligible versioned edits" and lists
"order-policy decision for held versus confirmed" as a dependency. That decision does not exist:

| Source                                                                          | What it says                                                                                                                                                                              |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [product-roadmap §2](../product-roadmap.md)                                     | Reservation "when an order is held or confirmed, with edits and cancellation releasing stock exactly once".                                                                               |
| [product-roadmap §7](../product-roadmap.md)                                     | "Stock reservation point (held versus confirmed)" and "allowed transitions and stock effects" are **still to confirm**.                                                                   |
| [01-domain-spec §1, §8 A1](01-domain-spec.md)                                   | "Held" is not a status. A1: stock is reserved at confirmation; a `new` order reserves nothing. Marked an **assumption** needing product confirmation.                                     |
| [01-domain-spec §9 "Open (P0 edits)"](01-domain-spec.md)                        | Lines are append-only and totals frozen, so a placed order cannot be edited in place. "Order edits need a design (for example revisions that supersede lines before confirmation)" first. |
| [module-pr-roadmap, open decisions](../module-pr-roadmap.md)                    | "Stock held/confirmed rules, allowed edit/cancel/return/stock effects ... verify current locked server semantics before changing them."                                                   |
| Pull requests, issues, [delivery log](../delivery-log.md) (searched 2026-12-31) | No later decision. [#84](https://github.com/Seller-Suite/sellerdesk/pull/84) is a read-only status quick-edit menu, not an edit flow.                                                     |

So the one implemented fact is: `new` holds nothing; `confirmed` and `processing` hold one `reserve` row per line
(`confirmOrder`, `cancelOrder`); deduction happens at ship. Everything about editing is undecided: which
statuses, which fields, what happens to stock and money. Building an edit now would mean guessing all of it.

## 2. What the server enforces today (verified, now pinned by tests)

- `order_items` rejects update and delete (SQLSTATE 23001). `orders_guard_update` freezes customer, currency, totals,
  address, fulfilment method, number, idempotency data and line count; only the four statuses and notes move.
- A deferred trigger requires exactly `line_count` lines whose sums equal the order totals, so a line cannot be
  appended to a committed order (`orders_item_totals`).
- One `reserve`, one `release` per `(workspace, order line, kind)` (unique index). A reservation cannot be topped up on a line.
- Net paid must stay in `0…total` and `payment_status` must equal the ledger at commit (deferred ledger checks, covered by
  `orderIntegrity.test.ts`, not re-pinned here). Because totals are frozen, no edit can lower a total below net paid today.
- No `PATCH`, `PUT`, `/edit`, `/lines` or `/revisions` route exists; all return 404.

`apps/api/__tests__/db/orderEditGuards.test.ts` pins the line, totals, line-append, reserve and route refusals above against real Postgres (12 tests, synthetic data, nothing
mutated outside a disposable database). It is a characterization test: **delete or replace it when the edit lands.**

## 3. Decisions needed (owner: product)

Each line lists a recommended default taken from the existing invariants. None is adopted.

1. **Editable statuses.** Recommend `new` first (no stock effect, A1). Then `confirmed` (needs release and reacquire).
   `processing` and later: recommend not editable (packing or shipping has started; fulfilment and returns own those).
2. **Editable fields.** Lines (variant, quantity, unit price override, discount), shipping charge, notes. Address, customer,
   conversation, currency and fulfilment method are frozen today; recommend they stay frozen (a change is a new order).
3. **Reprice or keep price.** On edit, do unchanged lines keep their snapshot price, and do new or changed lines take the
   current catalog price (or an authorised override, as at create)? Recommend: unchanged lines keep their snapshot.
4. **Money already recorded.** Recommend refusing an edit that lowers the total below net paid (consistent with A3 and the
   ledger range check) instead of auto-refunding. Needs product confirmation, since the alternative is a refund workflow.
5. **Stock shortfall on reacquire.** Recommend refusing the whole edit with a 422 on `lines.<n>.quantity` (A4, same as confirm),
   leaving the original lines and reservation intact.
6. **Archived variant or product on edit.** Confirm applies the "must be active" rule; recommend the same for added or
   changed lines, and none for unchanged lines.
7. **Permission.** Reuse `orders.create` (as confirm and cancel do) or add `orders.edit`.
8. **Invoices.** If an invoice exists (P0-13, not built), is the order edit-locked or does it supersede the invoice?
   Recommend: lock once an invoice is issued, until P0-13 defines revisions.
9. **Revision exposure.** Whether the seller sees history of superseded revisions in the order detail.

## 4. Proposed design (to build after §3)

- **Revision model, never in-place edits.** New migration (number to be claimed at integration, next is `0023`): a
  `revision` integer on `orders` (the optimistic version already exists as `orders.version`), and `order_items` gains
  `revision` plus `superseded_at`. Lines are still never updated or deleted; an edit inserts the next revision's lines and
  marks the previous ones superseded through a narrowly scoped, definer-only function, not a general trigger bypass.
  The totals freeze trigger and the `line_count` assembly trigger are re-expressed per revision. The migration is
  reviewed and additive; no data is rewritten.
- **Request.** `PATCH /api/workspaces/:workspaceId/orders/:orderId` (or `POST .../edit`), strict body: `expectedVersion`,
  replacement `lines`, `shippingMinor`, `notes`. It rejects totals, tax, cost, status, workspace and snapshot fields exactly as
  `createManualOrderInputSchema` does. Header `Idempotency-Key` is required; the hash covers `expectedVersion` and the canonical
  body, so a replay returns the stored result and a different body with the same key is 409.
- **Concurrency.** `expectedVersion` mismatch is 409 (new code `order_version_conflict`), distinct from a validation 422.
- **Transaction and locks**, in the same order as confirm and cancel: share-lock the acting member, `FOR UPDATE` the order row,
  products `FOR SHARE` then variants `FOR UPDATE` in `id` order. Check state, then the version, then stock, all after the locks.
- **Stock.** Compute per variant the net of released old lines and reacquired new lines, then check availability on the
  net. Write one `release` per old reserved line and one `reserve` per new line, with `reserved` and `version` updated once
  per variant, all in the transaction. Failure rolls back everything. Releasing exactly once is guaranteed by the existing
  unique `(workspace, order line, kind)` index because new revisions use new line ids.
- **Totals.** Server-owned, from `calculateOrderTotals`, integer minor units. Payment status is recomputed from the
  ledger by the existing triggers; the edit never writes the ledger.
- **Responses and compatibility.** Returns `{ order }` under the same `Accept` negotiation as the rest of the order API. The
  write gate stays default-off (`ORDERS_CREATE_ENABLED`); nothing here enables it.
- **Client and UI (after the API).** A typed `editOrder` request in `@repo/api-client` or `packages/orders/src/api`, an
  `useEditOrder` mutation that never retries automatically, query invalidation on `['orders', workspaceId, ...]`, and an
  edit-specific responsive form offered only when the server marks the order editable. The order detail screen and shell
  are a shared integration point (below).

## 5. Test matrix to implement with the edit (real Postgres, synthetic data)

State: edit `new` (no stock effect), `confirmed` (release and reacquire), `processing`, `shipped`, `delivered`,
`cancelled`, `returned` (refused, nothing written). Replay with the same key returns the stored result and does not
double release or reserve. Same key with a different body is 409. Stale `expectedVersion` is 409, a concurrent double edit
yields exactly one winner, and an edit racing confirm or cancel serialises on the order lock.
Stock: increase, decrease, line removed, line added, variant swapped, two lines of one variant, shortfall (whole edit refused,
original reservation intact), `reserved` and the ledger agree after every case, and a variant archived after confirmation.
Money: totals recomputed on the server and a client-sent total is rejected; total below net paid is refused; zero-total edge.
Tenancy and auth: cross-workspace order, removed member, missing permission, write gate off (503 after auth, before the
service). Snapshots: earlier revisions are unchanged, catalog price changes never rewrite them. Client: strict response
parse, idempotency key reuse on retry, 409 and 422 mapping, no automatic mutation retry. UI: only offered when editable,
keyboard and screen-reader behaviour, narrow and wide layouts, preserved draft on recoverable error.

## 6. Integration staging (centralized lock)

Files this work would need that are owned elsewhere, to be changed by the integration owner only:
`packages/contracts/src/orders/index.ts` and `packages/contracts/src/index.ts` (exports), `packages/database/src/schema/orders.ts`
and a new migration (shared schema), `apps/api/src/modules/orders/routes.ts` and `apps/api/src/app.ts` wiring (shared router),
`packages/orders/src/screens/orderDetailScreen.tsx` and `orderActionsPanel.tsx` (shared detail), and `API_ERROR_CODES`.
Coordinate with manual create (#90), return and RTO, settlement, stock adjustment and the status quick edit (#84).
