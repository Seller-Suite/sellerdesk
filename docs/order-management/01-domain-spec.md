# Order domain foundation (O1-A)

Scope: pure contracts and helpers in `packages/contracts/src/orders/`. No database, API, UI,
inbox, provider or payment-gateway code. Product direction is in the
[product roadmap](../product-roadmap.md); money, tenancy and stock rules are in AGENTS.md §4 and §8.

Items marked **Assumption** answer an open roadmap §7 question with a default so the slice can
ship. Each needs product confirmation before the database slice depends on it.

## 1. Independent states

An order has four separate states. Payment is derived from the ledger; the other three change only
through their own transition tables. A small set of coupling guards keeps them consistent, and no
state is ever computed from another.

| State      | Values                                                              |
| ---------- | ------------------------------------------------------------------- |
| Order      | new, confirmed, processing, shipped, delivered, cancelled, returned |
| Payment    | unpaid, partially_paid, paid, refunded (derived)                    |
| Fulfilment | unfulfilled, packed, shipped, delivered, rto                        |
| Return     | none, requested, approved, rejected, received, closed               |

The order list follows AGENTS.md §8. "Held" (roadmap) is not a status; see assumption A1.

### Transitions

- Order: new → confirmed, cancelled · confirmed → processing, cancelled · processing → shipped,
  cancelled · shipped → delivered, returned · delivered → returned · cancelled and returned are terminal.
- Fulfilment: unfulfilled → packed · packed → unfulfilled, shipped · shipped → delivered, rto ·
  delivered and rto are terminal.
- Return: none → requested · requested → approved, rejected · approved → received · received → closed ·
  rejected and closed are terminal.

### Coupling guards (`transitions.ts`)

- Fulfilment `unfulfilled` or `packed` needs the order in confirmed or processing; `shipped` needs
  processing; `delivered` and `rto` need shipped.
- Order `cancelled` needs fulfilment unfulfilled, so a packed order must be unpacked first and a
  cancelled order can never stay packed (fulfilment cannot be entered once cancelled). `shipped`
  needs fulfilment shipped; `delivered` needs delivered.
- Order `returned` needs fulfilment delivered or rto **and** return status received or closed. A
  delivered order is never marked returned automatically, and an RTO parcel needs an explicit return
  record (requested, approved, received after inspection) first. Receiving a return does not restock;
  restock is a separate inspected stock movement (§4).
- A return can be requested only while fulfilment is delivered or rto.
- Payment never gates fulfilment or order moves. A cancelled order with money received is refunded
  through the ledger, not by a state change.

## 2. Money

- Integer minor units (paise), `0 ≤ amount ≤ 2,147,483,647` (Postgres `integer`). Floats, NaN and
  unsafe integers are rejected. The order currency is the workspace's validated currency, resolved by `resolveOrderCurrency`; the
  launch allowlist is INR (assumption A5).
- Tax is a rate in basis points (`0–10000`). Tax per line = `floor((net × bps + 5000) / 10000)`,
  half up, integer arithmetic only. The order total is the sum of the line totals plus shipping.
- Discount is per line and may not exceed the line gross. Every step is range checked.
- The server computes all totals (`calculateLineAmounts`, `calculateOrderTotals`). Input schemas
  reject client-sent totals, tax rates and cost prices.

## 3. Create input and snapshots

`createManualOrderInputSchema` is strict. It carries `customerId`, optional `conversationId`,
`currency`, 1–100 lines (`variantId`, `quantity` 1–10,000, optional `unitPriceMinor` override,
`discountMinor`), `shippingMinor`, a `shippingAddress` and `notes`. It rejects `workspaceId`,
statuses, order number, totals and any tax or cost field. The workspace comes from the route and
validated membership. A price override needs its own permission in the API slice.

The server snapshots each item (product name, variant label, SKU, unit price, tax rate, discount
and amounts) and the address (recipient, E.164 phone, lines, city, state, postal code, country; a
six-digit PIN when the country is IN). Later catalog or customer edits never rewrite an order.

## 4. Stock

Per variant: `onHand` (physical), `reserved` (promised to orders), `available = onHand − reserved`.
Invariant: `0 ≤ reserved ≤ onHand`. Each movement is keyed by order, line and kind and applies once.

| Movement | Needs                                         | Effect                     |
| -------- | --------------------------------------------- | -------------------------- |
| reserve  | quantity ≤ available                          | reserved += q              |
| release  | open reservation, same quantity               | reserved −= q              |
| deduct   | open reservation, same quantity               | onHand −= q, reserved −= q |
| restock  | prior deduct, q ≤ deducted, `inspected: true` | onHand += q                |

A repeat with the same key and quantity is a no-op (`applied: false`); the same key with another
quantity is a conflict. Release and deduct are mutually exclusive. `adjustOnHand` applies count
corrections and cannot take onHand below reserved. Insufficient stock is rejected, not backordered
(assumption A4).

## 5. Payment ledger

The ledger is append-only entries of `payment` or `refund` with amount, method (upi, cash, cod,
bank_transfer, other) and optional reference. Actor, time and id are server-owned. `netMinor` is
paid minus refunded.

- Status: refunded if something was refunded and net is 0; paid if net ≥ total; partially_paid if
  net > 0; else unpaid. A zero-total order counts as paid.
- A payment above the remaining amount is rejected (`OVERPAYMENT`, assumption A3). A refund above
  the net paid is rejected (`REFUND_EXCEEDS_PAID`).
- Remaining amount is per order. There is no customer-level balance.
- Sharing an invoice or link records nothing. No gateway exists; COD is recorded when the seller
  records the collection.

## 6. Idempotency and tenancy

- `canonicalizeCreateOrderInput` returns a deterministic string (keys sorted, defaults applied,
  line order kept). The API hashes it and compares it with the stored hash for the same
  `Idempotency-Key`; a different hash is a conflict, the same hash returns the first result.
- The workspace is never taken from a body. Internal records carry `workspaceId`, actor,
  idempotency key, request hash, internal note and cost price; `toPublicOrder` builds the response
  from an explicit allowlist and then re-parses it with a strict schema, so none of these can leak.

## 7. Errors

`OrderDomainError` carries a code from `ORDER_ERROR_CODES`. They are not yet in `API_ERROR_CODES`;
the API slice maps them to responses.

## 8. Defaults A1–A6 (confirm before the database slice)

- A1. Stock is reserved at confirmation. There is no Held status; new orders reserve nothing.
- A2. Stock is deducted when the order ships.
- A3. Overpayment is rejected.
- A4. No backorders; insufficient stock blocks the reservation.
- A5. INR at launch. The order currency comes from the workspace's validated currency, never from a
  hardcoded default: `currency` in the create input is optional and must match the workspace, and a
  workspace currency outside `ORDER_CURRENCIES` is rejected (`UNSUPPORTED_ORDER_CURRENCY`). Supporting
  another currency means widening that one constant.
- A6. Inspected restock is whole-line or partial, once per line; discarding damaged goods is a return
  close with no restock.

State-integrity decisions (previously gaps): `returned` requires a received or closed return, and
`cancelled` requires fulfilment `unfulfilled`.

## 9. Database foundation (migration 0016)

Schema in `packages/database/src/schema/orders.ts`; no services or API yet. Constants come from
`@repo/contracts`. Every table has a `workspace_id`, composite `(workspace_id, id)` foreign keys,
RLS enabled with no policies (server access only), and integer `0…2,147,483,647` money checks.

| Table                   | Role                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `products`              | Catalog product (active or archived).                                                                                                         |
| `product_variants`      | Sellable variant: price, tax rate, SKU (unique per workspace), stock `on_hand` and `reserved` with `0 ≤ reserved ≤ on_hand`.                  |
| `order_counters`        | One row per workspace; `allocate_order_sequence(workspace)` increments it atomically and rolls back with the caller, so numbers are gap-free. |
| `orders`                | Order, with the four states, money totals, shipping-address snapshot, idempotency key and request hash.                                       |
| `order_items`           | Immutable line snapshots.                                                                                                                     |
| `stock_movements`       | Append-only stock history: reserve, release, deduct, restock, adjustment.                                                                     |
| `order_payment_entries` | Append-only payment and refund ledger.                                                                                                        |

Decisions in this slice:

- **Order number:** `ORD-` plus the sequence, zero-padded to six digits and widening beyond (generated
  column). Unique per workspace by sequence, number and idempotency key.
- **State checks:** `orders_state_combination` mirrors the contract guards (for example cancelled needs
  fulfilment `unfulfilled`; returned needs a received or closed return). Transitions themselves stay
  in `@repo/contracts`; a trigger only stops a cancelled or returned order changing status again.
- **Snapshots:** a trigger freezes customer, conversation, currency, totals, address, number,
  idempotency data and creator on `orders`. `order_items` is append-only, so lines cannot be edited.
  Editing a placed order needs its own design (revisions) in a later slice. Orders are never deleted.
- **Totals:** line checks enforce `gross = unit × quantity`, `net = gross − discount` and half-up tax;
  a deferred trigger requires 1 to 100 lines whose sums equal the order's subtotal, discount, tax
  and total at commit.
- **Stock:** no overselling at the database level (`reserved ≤ on_hand`); each order line has at most
  one movement per kind, a restock must be `inspected`, and an adjustment is a signed non-zero
  quantity with a reason and no line. Reserve, release, deduct and restock effects on the variant row
  are applied by the transaction service in the next slice.
- **Ledger:** a trigger locks the order row, rejects an overpayment or a refund above the net paid
  (`check_violation`), and sets `orders.payment_status` from the ledger; a repeated idempotency key
  reaches the unique constraint so a retry is a duplicate, not a false overpayment. Refunds are
  allowed on cancelled orders.
- **Actors:** `created_by_user_id` and `recorded_by_user_id` reference users, matching the contract.
  Workspace membership has only a partial unique key, so the actor cannot be a tenant-bound foreign
  key; services must check active membership in the workspace.
- **Open (P0 edits):** append-only lines and frozen totals mean a placed order cannot be edited in
  place. Order edits need a design (for example revisions that supersede lines before confirmation)
  before the edit feature ships.
- **Currency:** the database stores the order currency (INR allowlist); the workspace currency match
  is a service rule (§2).

## 10. Next slice

Transaction services and the create-order API: allocate the sequence, snapshot catalog and customer
data, compute totals with `@repo/contracts`, reserve stock on confirmation, apply state changes with
the contract guards, record ledger entries, and `POST /workspaces/:id/orders` with `orders.read` and
`orders.write` permissions.
