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

### Fulfilment method and the conditional address (migration 0021)

An order has a `fulfilmentMethod`: `courier`, `local_delivery`, `pickup` or `counter`. A request that
omits it means `courier`, so every client written before the field existed keeps working.

- **Address:** `courier` and `local_delivery` require a `shippingAddress` (the same snapshot rules as
  before). `pickup` and `counter` must not carry one (422 on field `shippingAddress`); no personal
  address data is stored for them, and the public order returns `shippingAddress: null`. The route
  schema, the service and a database check (`orders_address_by_method`) all enforce the pairing.
- **Immutable:** the method is part of the creation snapshot; the `orders_guard_update` trigger refuses
  to change it, with the totals and address.
- **Idempotency:** the request hash covers the method. A courier request, with the method omitted or
  explicit, keeps the exact canonical form it had before, so a key stored by earlier code still replays.
  For requests accepted by the negotiated contract and body validation, reusing a key with another
  method (or with an address added or removed) is a 409 `idempotency_conflict`. A legacy caller naming
  a non-courier method is refused with 426 before the idempotency lookup (see rollout contract below).
- **Unchanged:** the fulfilment status machine, stock reservation on confirm, deduction on ship, release
  on cancel, restock, shipping charge arithmetic and the payment ledger do not depend on the method.
  An address-free order still moves packed, shipped, delivered; a hand-over in person is recorded with
  those same steps.
- **UNRESOLVED (not specified by the product docs, so no policy was added):** whether pickup or counter
  orders may carry a shipping charge (nothing is enforced; the server accepts and totals whatever
  `shippingMinor` is sent), and separate status labels for pickup or counter (they reuse packed, shipped,
  delivered). Both need a product decision before any rule or label is built.

#### Rollout contract: old and new clients (`@repo/contracts` `orderContract`)

The public order gained `fulfilmentMethod` and a nullable `shippingAddress`, and the old strict response
schema rejects any extra key, so "deploy server and client together" is not safe. The shape is negotiated
per request instead.

- **Signal:** the request `Accept` header. A client that understands the new shape sends
  `application/vnd.sellerdesk.orders.v2+json, application/json;q=0.9`. That media type is CORS-safelisted
  (no new preflight) and an old server ignores it. The order router sends `Vary: Accept`.
- **Default (no v2 in `Accept`) is the legacy contract.** A courier order with an address is answered
  in the original strict shape (it parses with the frozen old schema): no `fulfilmentMethod`, `shippingAddress` present. This holds
  for detail, create, lifecycle and restock endpoints that return the order DTO. Lists and search
  never carried the address or method and are unchanged. Payment and refund endpoints return
  `{ entry, ledger }`, not an order DTO; their payloads and behaviour are unchanged (§10A).
- **Legacy caller, order it cannot represent** (`local_delivery`, `pickup`, `counter`, or no address):
  `426` with the typed error `client_upgrade_required`. The server never invents an address, drops the
  row, or returns the new fields to a caller that did not ask. GET detail refuses, and the order-DTO
  lifecycle and restock mutations refuse before writing. Payment and refund ledger mutations are not
  subject to this contract refusal. Once the auth, permission, write gate, body and key validation
  checks pass, a non-courier create body from a legacy caller receives 426 before the service or
  idempotency lookup runs. For requests accepted by those checks and the negotiated contract, creation
  returns 201, a matching replay returns the stored order projected for the caller (200), and a
  different request for the same key returns 409. After authentication and workspace validation, the
  writes-enabled gate answers 503 before reading a body or accessing order data; unknown or foreign
  order ids remain 404.
- **New client against an old server:** the client parses either the current shape or the legacy shape
  (lifted to `fulfilmentMethod: 'courier'`), so legitimate old courier responses still parse. An old server
  rejects non-courier creation (422), which is the expected, safe outcome.
- **Gate unchanged:** the order-writes gate stays default-off; nothing here enables it.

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
- **Totals and sealed assembly:** line checks enforce `gross = unit × quantity`, `net = gross − discount`
  and half-up tax. `orders.line_count` (1 to 100, frozen with the snapshot) is the number of lines the
  order is created with; a deferred trigger requires exactly that many lines whose sums equal the
  order's subtotal, discount, tax and total at commit. A line inserted into a committed order makes
  the count one too high, so even a zero-value line is refused (constraint `orders_item_totals`).
  Initial creation stays atomic: insert the order and all its lines in one transaction.
- **Stock:** no overselling at the database level (`reserved ≤ on_hand`); each order line has at most
  one movement per kind, a restock must be `inspected`, and an adjustment is a signed non-zero
  quantity with a non-blank reason (1 to 200 characters, not only whitespace) and no line; every other
  movement has no reason (`stock_movements_rule_2`, `_rule_3`). A line movement's foreign key is
  `(workspace_id, order_item_id, variant_id)` against `order_items_key_2`, so it must name the line's
  own variant, not merely a variant of the same workspace. Reserve, release, deduct and restock
  effects on the variant row are applied by the transaction service in the next slice.
- **Ledger and payment status:** `orders.payment_status` has no default, because the right initial
  value depends on the total: the inserter supplies it, a zero-total order as `paid` (matching
  `derivePaymentStatus`) and any other as `unpaid`. Three guards work together:
  1. A BEFORE INSERT trigger on `order_payment_entries` locks the order row and only validates: an
     overpayment or a refund above the net paid is refused (`order_payment_entries_overpayment`,
     `order_payment_entries_refund_exceeds_paid`, both `check_violation`). An entry whose id or
     workspace idempotency key already exists is returned untouched, so a retry is a duplicate (unique
     violation, or skipped by `ON CONFLICT DO NOTHING`), never a false overpayment, and a skipped
     insert cannot change an order.
  2. An AFTER INSERT trigger runs only for a row that was actually stored and recomputes
     `orders.payment_status` from the ledger.
  3. A deferred constraint trigger (on order insert, on `UPDATE OF payment_status`, and on ledger
     insert) independently re-reads the ledger at commit and requires `payment_status` to equal the
     derived status (`orders_payment_status_ledger`) and the net paid to stay between 0 and the total
     (`order_payment_entries_ledger_range`). A direct insert or update that disagrees with the ledger
     cannot commit; the update made by guard 2 agrees and is accepted.
     Refunds are allowed on cancelled orders. A zero-total order stays `paid` and accepts no entries.
- **Actors:** an order's creator and a ledger entry's recorder are workspace members, not users:
  `orders.created_by_member_id` and `order_payment_entries.recorded_by_member_id` are composite
  foreign keys `(workspace_id, member_id)` to `workspace_members (workspace_id, id)`, as
  `stock_movements.created_by_member_id` already is. Membership rows are soft-removed, never deleted: the schema lets a removed
  member (`removed_at` set) have `user_id` null while `display_name` stays, and
  `workspace_members.user_id` restricts deletion of a still-linked user. So the member row is a stable attribution target that
  does not block account removal. No order table references `users`. The member remove, leave and
  account-deletion flows are not built yet (invitation and member work, FND-17): the account-deletion
  flow must detach removed memberships (`user_id` to null) before deleting a user, and must decide
  what to do with an account that still has an active membership. The foreign key proves workspace
  membership, not that it is active; services must still check active membership when recording.

### Retention and erasure (pre-live blocker)

Order history is append-only by design: lines, stock movements and ledger entries cannot be updated
or deleted and an order cannot be deleted. Every order table also has a `no action` foreign key to
`workspaces`, and an order holds a customer shipping-address snapshot. Consequences, none yet
implemented:

- **Workspace teardown** (`workspaces.status = deleting`) cannot remove a workspace that has orders.
- **Customer erasure** keeps the customer row, but the order's address snapshot, notes and internal
  note are personal data that nothing can yet redact.
- **Former members:** order tables no longer block account removal (see Actors), but the flow that
  detaches a removed member from its user is not built yet.

The fix is a governed, audited retention and erasure pathway, designed with the inbox retention work
(`docs/unified-inbox/05-implementation-tasks.md` DB-06 and REL-05): purpose-built privileged
functions (definer-only, not callable by the API role) that anonymise or purge a specific scope,
write an audit event with the actor, scope and counts, and are exercised by tests, in place of any
general trigger bypass. This slice adds no bypass, no trigger disabling and no deletions.
**Before any live seller data is stored in these tables, the pathway must exist, and its
legal retention period for financial records must be confirmed.** Until then, teardown and erasure
requests for workspaces with orders must be refused rather than worked around.

- **Open (P0 edits):** append-only lines and frozen totals mean a placed order cannot be edited in
  place. Order edits need a design (for example revisions that supersede lines before confirmation)
  before the edit feature ships.
- **Currency:** the database stores the order currency (INR allowlist); the workspace currency match
  is a service rule (§2).

## 10. Manual create-order endpoint (O1-C)

`POST /api/workspaces/:workspaceId/orders` (`apps/api/src/modules/orders/`), body
`createManualOrderInputSchema`, header `Idempotency-Key` (required), response `{ order }` as the public
DTO negotiated as described above: for requests accepted by the contract and body validation, 201 when
created, 200 on a matching replay. A non-courier create request from a legacy caller fails with 426
before the service and idempotency lookup.

- **Write gate (default OFF):** the retention and erasure pathway above does not exist, so live order
  writes are gated by `ORDERS_CREATE_ENABLED` (a true/false flag in `apps/api/src/env`, default `false`,
  the same pattern as `INBOX_OUTBOUND_SENDER_ENABLED`). While it is off the route answers 503
  `service_unavailable` after authentication, membership and `orders.create` are checked and before the
  body is read, and the service is never called: no order, line, number, stock or ledger row is written.
  Enable it only in a disposable development or test configuration, never against live seller data
  and never in production. Lifting the gate needs, first, the governed and audited retention and
  erasure pathway in the section above (with the legal retention period for financial records
  confirmed), exercised by tests; this slice adds none of that and no deletion or bypass.

- **Access:** a signed-in active member; `orders.create` (every role). The order records the acting
  member (`orders.created_by_member_id`, from the validated membership), never a client-supplied value. Linking a conversation also
  needs `inbox.read`. A line price that differs from the catalog needs `orders.priceOverride` (owner and
  admin); a price equal to the catalog is not an override, but any non-zero discount also needs it, so an
  agent cannot discount a line or sell it below its catalog price, including down to zero (a default the
  owner can relax with a separate discount permission). A variant whose catalog price is itself zero
  (allowed, `sale_price_minor` is 0 or more) sells at that price with no override, because that is not
  a change from the catalog; who may set a catalog price is the catalog's own permission, not this
  slice's. Everything else is refused with 403.
- **Actor revalidation:** before any create-order replay lookup or write, the service rechecks the exact
  signed-in user ID, member ID and workspace ID from middleware. The membership must be active in
  an active workspace and its currently stored role must grant `orders.create`; the claim from the
  route can only narrow the stored role, including `orders.priceOverride` for new writes and
  `inbox.read` for conversation-linked input. The workspace and membership rows are read
  `FOR SHARE` before the workspace/key advisory lock, then the relevant current customer and any
  contact then conversation are share-locked during their tenant and erasure/link checks (the same
  contact-before-thread order as inbox receipt processing). Concurrent
  updates to those rows completed first are seen; those begun later wait for the transaction.
  A failed actor check is a generic 403 without reading order data. A matching replay still requires
  a non-erased customer and a valid same-customer conversation link, never re-prices catalog items,
  and performs no write. The existing canonical hash format and courier compatibility are unchanged.
  Other lifecycle services continue using their existing actor checks.
- **Tenancy, fail closed:** the workspace comes from the validated membership. The customer (not
  erased), each variant (active, on an active product) and the conversation must belong to the
  workspace, and the conversation's contact must be linked to that same customer; otherwise 422 with
  the field named. There is no inline new customer yet, so an existing customer ID is required.
- **Server-owned values:** unit price, tax rate, cost price, names and SKU come from the locked catalog
  rows; totals, number, statuses and currency come from the server. The currency is the workspace's
  (`resolveOrderCurrency`). Client totals, tax, cost, status or workspace fields are rejected (422).
- **Result:** one transaction allocates the number and writes the order and its immutable line
  snapshots. It stores the line count it was created with (`line_count`, sealing the lines at commit)
  and the payment status for an empty ledger, `derivePaymentStatus(totalMinor, [])`: unpaid, or paid
  only when the total is zero (a fully discounted order, which needs the override permission, or lines whose catalog price is zero). The order is new, unfulfilled,
  with no return and no stock reserved (stock is reserved when the order is confirmed, in a later
  slice). No payment entry is written, and nothing else marks it paid.
- **Idempotency:** the hash is SHA-256 over workspace, acting member and the canonical input (ids lowercased).
  A transaction-scoped advisory lock on the workspace id (lowercased, as Postgres matches a uuid in any case) and the exact key serialises concurrent retries; the first
  creates, the rest replay the stored order. After the contract and validation checks, the same key
  with another request or member is 409. A refused request writes no order and burns no number.
- **Not in scope yet:** confirm (O1-E, section 12), cancel (O1-F, section 13) and other state changes, payments, stock reservation, plan
  limits (`orders.max`), draft orders, order editing.

## 10A. Payment ledger service and endpoints (O1-G, O1-G2)

`recordLedgerEntry(db, request)` in `apps/api/src/modules/orderPayments/` records one manual payment or
refund on an order. No money moves and no gateway, payment provider, invoice, fulfilment or migration is
involved; it only writes the seller's own ledger row (`order_payment_entries`).

- **Endpoints (O1-G2):** `POST /api/workspaces/:workspaceId/orders/:orderId/payments` and `.../refunds`
  (`createOrderPaymentRoutes`, mounted additively in `createApp` as the optional `orderPaymentRoutes`).
  The path fixes the kind. The body is `recordLedgerEntryInputSchema` without `kind` (strict: a `kind`,
  status, workspace, actor or time field is a 422), header `Idempotency-Key` required. Response
  `{ entry, ledger }`: 201 when recorded, 200 on replay.
- **Rollout gate:** the endpoints use the O1-C order-write gate, `ORDERS_CREATE_ENABLED` (default `false`).
  The order is sign-in (401), membership (404), the dedicated permission (403), then the gate: while off
  every call answers 503 `service_unavailable` before the body is read and before any query, so nothing
  is written. The flag now covers all order writes, ledger entries included, and the same warning applies:
  never enable it for live seller data or production (see Retention and erasure).
- **Permissions:** `orders.recordPayment` (owner, admin, moderator, agent: the order-creating roles; the
  moderator inherits the agent set) and `orders.recordRefund` (owner and admin only), in `@repo/contracts`.
  Neither is granted by `orders.create` or `orders.priceOverride`. There is no viewer role today; a caller
  with neither permission is refused, and a non-member is a 404. The service re-checks the permission for the
  kind against the member's **stored** role inside the transaction (see "Current actor"), so a caller that
  bypasses the route, or holds a stale session or permission snapshot, is still refused.
- **Current actor:** like confirm (§12), before any order is read and before a replay is looked up, the service
  reads the acting member joined to its workspace and requires an unremoved member of an `active` workspace
  whose stored role grants the permission for the entry kind (payment: `orders.recordPayment`, refund:
  `orders.recordRefund`). The request's `permissions` snapshot can only narrow that, never widen it. The member
  row is read `FOR SHARE` and held until the transaction ends, so a concurrent removal or role change waits for
  the write and the next request fails closed; a downgraded member can no longer refund, and a replay of an
  earlier entry is refused with the same `forbidden`. Lock order is advisory key lock, member, order. A request
  has no user id today (the route resolves the user to the member), so the binding is workspace, member,
  workspace status and role.
- **Errors:** `not_found` 404 (another workspace's order and a missing one are identical),
  `idempotency_conflict` 409, `forbidden` 403, validation 422. An overpayment or a refund above the net paid
  (`OVERPAYMENT`, `REFUND_EXCEEDS_PAID`) and a payment on a cancelled or returned order (`order_terminal`) are 422
  `validation_failed` with the field named (`amountMinor`, `orderId`). Other domain errors are not mapped and
  surface as 500.
- **Caller contract:** the route passes `workspaceId`, `memberId` and `permissions` from the validated
  session and membership, the `orderId` path value, the `Idempotency-Key` header and the parsed body. Nothing
  tenant-, actor-, status- or time-related is read from the body.
- **One transaction:** advisory lock on workspace (lowercased, as the database writes it) and the key as sent, current-actor check (a removed, foreign or
  insufficiently privileged member, or an inactive workspace, is `forbidden`), workspace-scoped `SELECT ... FOR UPDATE` on the order, replay lookup,
  `assertLedgerEntryAllowed` against the locked ledger, insert, then a read-back of `orders.payment_status`,
  which the database derives (AFTER INSERT trigger) and which must equal `derivePaymentStatus`. The ledger
  triggers remain the backstop; their `check_violation`s map to the same domain errors.
- **Idempotency:** the key is unique per workspace across payments and refunds. The hash is SHA-256 over
  workspace, acting member, order and the canonical entry (kind, amount, method, reference or null). The same
  key and hash returns the original entry (nothing written; the summary is the order's current position); any
  other hash, member, order or kind is a conflict. A refused request writes nothing and does not burn the key.
- **Rules:** overpayment and a refund above the net paid are rejected (A3). A zero-total order stays `paid` and
  rejects every entry. Cancelled and returned are the terminal order statuses: a new payment on either is
  refused, an assumption to confirm (the spec only says money received is refunded through the ledger),
  while a refund of money already recorded stays allowed on both. The ledger response keeps the plain
  `remainingMinor` helper (the ledger guards' own position) even on a terminal order; only the order read
  (§11) reports 0 there. Whether the ledger response should report 0 too is not settled by this spec and is
  left unchanged.
- **Cancellation (§13) and the ledger are independent.** Cancelling releases stock and never reads or writes a
  ledger row or the payment status; afterwards a new payment is refused (`order_terminal`), the earlier
  entry still replays, and a refund up to the net paid is recorded. Each path re-checks the current member
  and role itself, on replay too. Covered with the real services in `apps/api/__tests__/db/orderCancelLedger.test.ts`.
  Neither path moves money or marks anything paid.
- **Attribution and audit:** `recorded_by_member_id` and `recorded_at` on the append-only row are the audit
  trail. A separate `audit_events` row is not written because `AuditAction` is constrained in the database, so
  adding an action needs a contract change and a migration.
- **Out of scope:** payment links or "paid by link", customer-level balances (the result has only the
  order's own position), invoices, payment-gateway calls, order status changes.

## 11. Order read endpoints (O1-D)

`GET /api/workspaces/:workspaceId/orders` (list) and `GET /api/workspaces/:workspaceId/orders/:orderId`
(detail), in `apps/api/src/modules/orders/` (`readOrders.ts`, `routes.ts`). Read only: no state change,
payment action, stock movement or provider call.

- **Access:** a signed-in active member with `orders.read`, a new permission granted to every role
  (owner, admin, moderator, agent), like `orders.create`. There is no per-member scoping: every member
  with the permission sees every order of the workspace (**decision to confirm**: it matches the roles
  matrix in `docs/unified-inbox/08` §1.1). `conversationId` is returned only to a member who also has
  `inbox.read`, otherwise `null`. No migration: permissions live in code.
- **Tenancy, fail closed:** the workspace comes from the validated membership, never from the query. A
  non-member gets 404 (workspace); a missing, malformed or other-workspace order id gets one identical
  404 `not_found`, so ids reveal nothing. Every query filters on `workspace_id`, including the line and
  ledger reads.
- **List:** `{ items, nextCursor }`, newest first. Query (strict, unknown keys are 422): `status`,
  `paymentStatus`, `fulfilmentStatus`, `returnStatus` (exact, from the contract enums), `customerId`,
  `orderNumber` (exact, case-insensitive, for example `ORD-000123`), `createdFrom` (inclusive) and
  `createdTo` (exclusive) as ISO datetimes with `createdFrom < createdTo`, `cursor`, `limit` (default
  25, 1 to 100). There is no free-text or customer-name search yet: it has no index and would read
  customer data, so it waits for a customer-search slice.
- **Pagination:** keyset on `order_sequence desc`. The sequence is unique per workspace, immutable and
  allocated in commit order (the counter row is locked until commit), so there is no tie to break and no
  duplicate or skipped row, even when many orders share a `created_at`. It rides the existing unique
  index `orders_key_1`, so no new index. The cursor is opaque base64url (`{v:1,s:sequence}`), validated
  on decode; a token the API did not issue is 422 on `cursor`. A cursor only positions the scan inside
  the caller's workspace and is not bound to the filters.
- **List item:** the four states, `orderNumber`, `customerId`, `currency`, `totalMinor`, `lineCount`,
  `unitCount`, a `payment` summary and the timestamps. No lines, address or notes.
- **Detail:** `{ order }` is the public order from the create endpoint (immutable line snapshots, totals,
  address snapshot, customer-visible notes) plus the `payment` summary. It is built through
  `toPublicOrder`, so tenant, actor, idempotency, cost price and the internal note never leave the
  server. Payment ledger rows, their references and actors are not returned.
- **Payment summary:** `paidMinor`, `refundedMinor`, `netPaidMinor` and `remainingMinor` (per order,
  never negative) from the ledger sums, using the contract ledger helpers. A cancelled or returned order is
  terminal and has nothing left to collect, so the public `remainingMinor` is 0 while `paidMinor`,
  `refundedMinor`, `netPaidMinor` and the trigger-maintained `paymentStatus` still show what the ledger
  holds (money received on such an order is refunded through the ledger, §3). Every non-terminal order,
  including a partly or fully refunded one, keeps the ledger-derived remaining. Only this read changes:
  the ledger guards keep the plain `remainingMinor` helper. A list page and each detail read run in one repeatable-read, read-only
  transaction, so the status and the sums agree.
- **Fulfilment summary:** the independent `fulfilmentStatus` and `returnStatus`. No carrier, tracking or
  delivery-date fields exist yet and none are invented.
- **Limitation:** the shipping address snapshot of an order keeps its personal data after the customer is
  erased; erasure handling for order snapshots needs its own decision.

## 12. Confirm order and reserve stock (O1-E)

`POST /api/workspaces/:workspaceId/orders/:orderId/confirm` (no body), in
`apps/api/src/modules/orders/` (`confirmOrder.ts`, `routes.ts`). Response `{ order }` (the public order,
status `confirmed`), 200 for a first confirmation and for a replay. No migration: the O1-A schema already
holds the ledger, the `reserved` column and every guard this needs.

- **Access:** a signed-in active member with `orders.create` (every role). No separate confirm permission
  exists, so confirming needs the permission that places an order (**decision to confirm**; a dedicated
  `orders.confirm` is a one-line change). The service re-checks it. `conversationId` is returned only to a
  member who also has `inbox.read`, otherwise `null`.
- **Tenancy, fail closed:** the order is looked up by workspace and id together. A missing, malformed or
  other-workspace order id is one identical 404 `not_found`; a non-member gets 404 (workspace).
- **State:** only `new` can be confirmed, through `assertOrderStatusTransition`. `confirmed` replays; every
  other status (processing, shipped, delivered, cancelled, returned) is refused with 422 on field `status`.
  Payment, fulfilment and return states are not changed, and nothing is deducted: stock is deducted when
  the order ships (A2).
- **Locking:** one transaction locks the order row `FOR UPDATE` first, then the products of the order's
  variants `FOR SHARE` in product `id` order, then the variant rows `FOR UPDATE` in `id` order (parent
  before child). Concurrent confirmations of one order serialise on the order lock, and confirmations of
  different orders take shared products (compatible share locks) and variants in one sequence, so they
  cannot deadlock. State, catalog status and stock are read after the locks are held. Any future writer
  that archives a product must take the product row before its variant rows, or it can deadlock with this.
- **Stock:** available is `on_hand − reserved` of the locked row. Lines of one variant are checked against
  their combined quantity. Any shortfall refuses the whole confirmation with 422 and the field
  `lines.<n>.quantity` (position − 1, as on create) for every line of a short variant; nothing is written,
  and there is no backorder (A4).
- **Ledger:** one immutable `reserve` row per order line (quantity, variant, order line, acting member),
  plus `reserved += quantity` on the variant and a version bump, all in the same transaction as the status
  change. The existing unique index (`workspace, order line, kind`) means a line can never be reserved
  twice, even if the service guard were bypassed.
- **Replay:** confirming a `confirmed` order writes nothing and returns the order with 200, after checking
  the ledger holds exactly one reserve row per line with that line's variant and quantity (it never reserves
  again, and it does not re-check the catalog). If a row is missing or differs, the request fails (500)
  instead of replaying, because that is a data fault. There is no `Idempotency-Key`: the state and the unique ledger index make a retry safe.
- **Errors:** no new API error codes. State and stock refusals use 422 `validation_failed` with `fields`,
  like create; dedicated 409 codes (for example for a stale state or insufficient stock) are a later
  decision.
- **Catalog at confirmation:** once the variant rows are locked, every line's variant and its product must
  still be `active`. If one was archived after the order was placed, the whole confirmation is refused with
  422 `validation_failed` and the field `lines.<n>.variantId`, and nothing is reserved. The product rows
  are held `FOR SHARE` until the transaction ends, so a product archive that is in flight is waited for
  and then refused, and one that starts afterwards waits until the confirmation commits (confirm is
  linearised before the archive; the reservation stays and archiving does not cancel it). Create still
  locks only the variant rows; that is unchanged here.
- **Write gate (pre-live blocker unchanged):** confirmation reserves stock and changes an order, so it sits
  behind the same default-OFF `ORDERS_CREATE_ENABLED` gate as create. While it is off the route answers 503
  `service_unavailable` after authentication, membership and `orders.create` are checked, before the
  service is called: no order, stock or ledger row changes, and a replay is refused too. Enable it only in a
  disposable development or test configuration. The retention and erasure pre-live blocker (section above)
  still applies; this slice does not lift it.
- **Not in scope:** pack, ship and deduct, cancel and release, return and restock, payment entries,
  UI and provider messages.

## 13. Cancel order and release stock (O1-F)

`POST /api/workspaces/:workspaceId/orders/:orderId/cancel` (no body), in `apps/api/src/modules/orders/`
(`cancelOrder.ts`, `routes.ts`). Response `{ order }` (the public order, status
`cancelled`), 200 for a first cancellation and for a replay. No migration: the O1-A schema already holds the
ledger, the `release` kind, the unique (`workspace, order line, kind`) index and the append-only trigger.

- **Write gate (default OFF):** cancellation releases stock and changes an order, so it sits behind the same
  default-OFF `ORDERS_CREATE_ENABLED` gate as create and confirm. While it is off the route answers 503
  `service_unavailable` after authentication, membership and `orders.create` are checked and before the
  service is called: no order, stock or ledger row changes, and a replay is refused too. Enable it only in a
  disposable development or test configuration; the retention and erasure pre-live blocker is unchanged.
- **Access and tenancy:** a signed-in active member with `orders.create` (every role), the same decision as
  confirm (a dedicated permission is a one-line change); the service re-checks it. The order is looked up by
  workspace and id together, so a missing, malformed or other-workspace id is one identical 404.
- **Actor revalidation:** the same shared check as confirm (section 12), first in the transaction and before
  any order is read, so a first cancellation and a replay are treated alike: the member id must belong to the
  request's workspace and not be removed, the workspace must be `active`, and the stored role must grant
  `orders.create`. The member row is read `FOR SHARE` until the transaction ends, so a removal waits for an
  in-flight cancellation and a removal already in flight is waited for and then refused (403 `forbidden`,
  nothing read or written). `conversationId` needs the stored role to hold `inbox.read` as well as the
  request's own claim.
- **State:** the contract decides (`assertOrderStatusTransition(…, 'cancelled')`). `new`, `confirmed` and
  `processing` orders with fulfilment `unfulfilled` can be cancelled. Packed, shipped, delivered, returned
  and any other state are refused with 422 on field `status`; cancelling never moves fulfilment (a packed
  order must be unpacked by its own step first, so there is no pack or ship transition here). A cancelled
  order replays (200, nothing written).
- **Locking:** one transaction share-locks the acting member, locks the order row `FOR UPDATE`, then, only
  when stock is held, the product rows `FOR SHARE` and the variant rows `FOR UPDATE` in `id` order, the same
  sequence and the same shared helper as confirm. Confirm and cancel of one order serialise
  on the order lock: if cancel wins, confirm finds a cancelled order and is refused; if confirm wins, cancel
  releases what it reserved.
- **Release:** a `new` order holds no stock, so no release is written. A `confirmed` or `processing` order
  gets one immutable `release` row per line, whose quantity is the quantity of that line's recorded
  `reserve` row, which must equal the line quantity (a mismatch is a ledger fault, below), attributed to the
  acting member of the workspace (the database refuses a member of another workspace or a variant other than
  the line's). `reserved -= quantity` per variant with a version bump, and the status change, all happen in
  one transaction. Variants are locked in sorted id order. A variant or product archived after confirmation
  does not block the release (unlike confirm). The unique ledger index means a line can never
  be released twice even if the service guard were bypassed. Reserve rows stay; the reservation history is
  never rewritten. Nothing is deducted or restocked.
- **Fail closed (500, nothing written):** a ledger that does not match the order state: a `new` order with a
  reservation, a `confirmed` or `processing` order missing any line's reservation (all lines must agree), a
  reserve or release on another variant than the line, a reserve whose quantity differs from the line, more
  than one reserve or release for a line, a release without a matching reserve, a release of another quantity, a pre-existing release or deduct before cancelling, a cancelled order that still holds
  its reservation, or any deduct/restock row on an order being cancelled. A variant whose `reserved` cannot
  cover the recorded reservation is refused through the contract stock rules, and the whole transaction,
  including the other variants, rolls back.
- **Payments:** untouched. Per the contract, payment never gates an order move and a cancelled order with
  money received is refunded through the ledger, not by a state change. Cancel does not read, write or derive
  payment state: `paymentStatus` and every ledger entry stay as they were, and a refund can still be recorded
  against the cancelled order afterwards. No refund, payment-link or provider call is made.
- **Errors:** no new API error codes. A state refusal is 422 `validation_failed` with `fields.status`, like
  confirm.
- **Not in scope:** pack and ship (with deduct), return and inspected restock, payment and refund entries,
  customer messages on cancel, UI.

## 14. Process, pack, ship, deduct stock and deliver (O1-H)

`POST /api/workspaces/:workspaceId/orders/:orderId/process`, `/pack`, `/ship` and `/deliver` (no body), in
`apps/api/src/modules/orders/` (`fulfilOrder.ts`, `routes.ts`). Response `{ order }` (the public order), 200
for a first move and for a replay. No migration: the O1-A schema already holds the `deduct` kind, the unique
(`workspace, order line, kind`) index and the state-combination check. The retention and erasure pre-live
blocker (section 9) still applies.

- **Write gate (default OFF):** every step changes an order, and ship moves stock, so all four sit behind
  the same default-OFF `ORDERS_CREATE_ENABLED` gate as create, confirm, cancel and the payment endpoints.
  While it is off each route answers 503 `service_unavailable` after authentication, membership and
  `orders.create` are checked and before the service is called (a malformed id is not looked at first): no
  order, stock or ledger row changes, and a replay is refused too. Enable it only in a disposable
  development or test configuration. The gate is independent of `CATALOG_WRITES_ENABLED`.
- **What moves:** process is `confirmed` to `processing`, status only: fulfilment (`unfulfilled` or
  `packed`) stays as it is, no stock moves, and every line must still hold its open reservation. Pack is
  fulfilment `unfulfilled` to `packed` on a `processing` order; the order status stays `processing`, and a
  `confirmed` order cannot be packed even though the fulfilment table alone would allow it. Ship is
  `processing` plus fulfilment `packed` to `shipped` plus `shipped`; deliver is `shipped` plus `shipped` to
  `delivered` plus `delivered`. For ship and deliver, status and fulfilment change in one `UPDATE` guarded on
  both prior values, because the contract makes each depend on the other (order `shipped` needs fulfilment
  `shipped`, fulfilment `shipped` needs order `processing`). The service checks the fulfilment step with
  `assertFulfilmentStatusTransition`, then the order step with `assertOrderStatusTransition` on the
  resulting pair; a refusal is 422 on field `status` (each step uses its own message).
- **Chain:** the services run confirmed, processing, packed, shipped, delivered with no forced state. The
  contract has no `unfulfilled` to `shipped` move, so ship refuses a `processing` order that is not
  `packed`. Un-packing (`packed` to `unfulfilled`) is a contract move with no service yet; `rto`, returns
  and restock are not touched. A real-Postgres test drives the whole chain through the HTTP routes and
  proves one `deduct` per line at shipment, only `reserve` and `deduct` rows in the ledger, and no stock or
  ledger change at process, pack, deliver or any replay.
- **Access and tenancy:** a signed-in active member with `orders.create` (every role; the same decision to
  confirm as confirm and cancel, a dedicated fulfilment permission is a one-line change), re-checked in the
  service. The order is found by workspace and id together, so a missing, malformed or other-workspace id is
  one identical 404.
- **Actor revalidation:** the same shared check as confirm and cancel (section 12), first in the
  transaction and before any order is read, so a first move and a replay are treated alike: the member id
  must belong to the request's workspace and not be removed, the workspace must be `active`, and the stored
  role must grant `orders.create`; the member row is read `FOR SHARE` until the transaction ends (403
  `forbidden`, nothing read or written, otherwise). `conversationId` needs the stored role to hold
  `inbox.read` as well as the request's own claim.
- **Locking:** one transaction share-locks the acting member, locks the order row `FOR UPDATE`, then (pack
  and ship only) the product rows `FOR SHARE` and the variant rows `FOR UPDATE` in `id` order, the same
  sequence and the same shared helper as confirm and cancel, so process, pack, ship, confirm, cancel and
  payments serialise on the order and cannot deadlock on shared variants. State and ledger are read after
  the locks are held. Pack locks the variants only to verify that each variant's `reserved` count covers the
  sum of this order's open reservations on it; a shortfall fails closed (500, nothing written). A variant or
  product archived after confirmation does not block packing or shipping.
- **Stock (A2):** ship writes one immutable `deduct` row per line, equal to that line's recorded `reserve`,
  attributed to the acting member, through `applyStockMovement`; per variant `on_hand -= q`,
  `reserved -= q` and the version bumps, in the same transaction as the state change. Reserve rows stay.
  Deliver moves no stock. Nothing is released or restocked; ship after cancel and cancel after ship are both
  refused, so stock is deducted exactly once, and a concurrent ship and cancel (or two ships) serialise on
  the order lock and leave exactly one outcome.
- **Ledger checks (fail closed, 500, nothing written):** every line must have exactly one `reserve` on its
  own variant with the line's quantity, no other kind, and (for process, pack and ship, and for the replays of process and pack) no
  `deduct` yet; for deliver and for a ship replay every line must have that reserve plus exactly one `deduct`
  of the same quantity. A mismatch, a half-reserved or half-deducted order, a sealed line count that
  disagrees with the lines read, a variant whose `reserved` cannot cover the reservation (rolls back every
  variant), a variant row that cannot be updated, or a state changed under the guard all throw instead of
  being repaired.
- **Replay:** only the exact target state replays (`processing` with fulfilment `unfulfilled` or `packed` for
  process, `processing` plus `packed` for pack, `shipped` plus `shipped` for ship, `delivered` plus
  `delivered` for deliver), after re-verifying the ledger, with nothing written. A shipped order asked to
  ship after it was delivered is refused, not replayed. There is no idempotency key: state and the unique
  ledger index make a retry safe, as for confirm and cancel.
- **Payments untouched:** no payment, refund, ledger or `payment_status` read or write, and no payment
  state gates a move; an unpaid or partly paid order ships and is delivered as is, a cancelled order keeps
  its payment and refund ledger independent of these steps, and nothing is marked paid or refunded. No
  courier, carrier or provider is called.
- **Errors:** no new API error codes. A state refusal is 422 `validation_failed` with `fields.status`, like
  confirm and cancel.
- **Not in scope:** unpack, tracking and carrier fields, courier or provider calls, customer messages, rto,
  return and inspected restock, payment entries on these steps, UI.

## 15. Next slice

Unpack, return and inspected restock, and tracking and carrier fields. Customer-name search belongs to those slices. A separate read endpoint,
`GET /api/workspaces/:workspaceId/orders/:orderId/payment-history`, returns the recorded payments
and refunds newest first, including integer minor units, method, recorded time and workspace-scoped
recording member ID. It requires active membership and `orders.read`, is independent of the write gate
and is private/no-store. The service re-checks, in the same repeatable-read snapshot as the order and
the page, that the member row still belongs to the validated session user in an active workspace and
holds `orders.read`. A membership that changed after the route's own lookup is refused 403; one the
lookup already sees as changed is the usual 404 for a non-member. The page defaults to 25 entries (maximum 100); the next cursor is the final
entry ID scoped to that order, with recorded time and ID used to break ties. Reference free text,
idempotency keys, hashes and actor profile data are not returned. Neither reads nor pagination change
ledger state. The detail and list summaries remain authoritative for total payment amounts.
