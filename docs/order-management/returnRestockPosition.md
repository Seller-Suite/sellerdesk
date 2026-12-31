# Return and restock position (P0-07)

A read-only, per-order view of where a return stands and what a restock did. It exists so the order
detail can show restock history and stop offering a restock that the server would refuse.

## What already existed (unchanged)

| Step                     | Endpoint                                   | Guard                                                                                                                                                                              |
| ------------------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Return to origin (RTO)   | `POST .../return-to-origin`                | Shipped parcel only; order status stays `shipped`, fulfilment becomes `rto`; stock stays deducted.                                                                                 |
| Request, approve, reject | `POST .../return/{request,approve,reject}` | Contract transition guard, one `UPDATE` guarded on the prior status, fulfilment and return status, version bump, order row locked `FOR UPDATE`, ledger must classify `deducted`.   |
| Receive, close           | `POST .../return/{receive,close}`          | Same guard. Closing writes no stock and no payment, so it is also how goods are written off.                                                                                       |
| Inspected restock        | `POST .../return/restock`                  | Return must be `received`; each line restocked once, at most the deducted quantity; variants locked in id order; `inspected: true` on the movement; replay is exact or a conflict. |

None of these steps take an `expectedVersion`; their compare-and-set is the in-transaction guarded
`UPDATE` (pack and unpack are the only steps with a client version precondition). A restock does not bump
the order version; it bumps each restocked variant's version.

## What this adds

`GET /api/workspaces/:workspaceId/orders/:orderId/return-position` (`orders.read`, private, `no-store`).

- Reads the order, its lines and its stock movements in one `REPEATABLE READ`, read-only snapshot, after
  re-checking the member against the workspace. A missing, malformed or other-workspace order is one 404.
- Returns the three independent states, a `ledger` reading (`not_deducted`, `deducted`, `inconsistent`),
  per line `orderedQuantity`, `deductedQuantity` and `restockedQuantity` (null when none), and
  `restockOpen` (received return, `deducted` record, at least one shipped line without a restock).
- Returns no stock level, payment, refund or balance figure, and writes nothing.
- A cancelled order (reserve then release) reads `not_deducted`. A record that deducted or restocked but
  fails the ledger check reads `inconsistent`; its lines report nothing deducted or restocked and no
  restock is offered.

## Client behaviour

- `getReturnPosition` (`@repo/api-client`) validates the response and refuses one for another order.
- `useReturnPosition` keys the cache by user, workspace, role and order, never retries, drops the answer
  when unused, and reads nothing without `orders.read`. A 401, 403 or 404 is latched for the visit (the same
  latch shape as the order list): the figures are hidden for good, the whole order detail locks through the
  same `onAccessLost` the payment history uses (private caches are cleared, including the position), and a
  later 500 or success cannot bring them back. A refusal that arrives after the visit retired, or that was
  sent under another user, workspace, role or order, is ignored.
- The return card reads the position only once a return exists, and only where a host turned it on
  (`returnStockEnabled` on `OrderDetailScreen`, default off). The Orders landing embeds the detail without
  that host, so there the card shows the return status and a plain "not available in this view yet" note,
  reads no position and offers no restock, while the rest of the detail works. Only `OrderDetailHost`
  (which checks session, user, workspace and client agree) turns it on.
- A position read for another order version or return status is not shown as current. While the position
  is refreshing, failed to refresh or is refused, nothing from the cached record is rendered: no line names,
  shipped figures, hints, caps or review; every write is disabled. A failed refresh offers its own retry.
  A retry kept from an earlier render sends nothing once the visit retired, was refused or changed scope;
  every position request checks the visit just before it is sent and again when the answer arrives.
- The restock form offers only lines with shipped units and no restock, caps each at the shipped quantity,
  and reviews before sending. The committed review is a live token held in a ref: Back, any edit, a new
  review, a changed generation, line or cap, and unmounting retire it synchronously, so a Confirm handler
  kept from before cannot send an old review (same order and cap, different quantity included).
- Confirming first reads the position afresh. If that read fails, or the fresh position no longer matches
  the review, nothing is sent and the review is dropped. `useRestockReturn` then requires a guard: at the
  moment of sending the owner must be live (mounted, position visit unrefused and in scope, review still
  the live one in the same generation), the position query must be settled successfully (idle, no error)
  and hold exactly the position verified for this confirmation, and the permission, no open refresh, an
  open restock and each reviewed line, quantity and cap are re-checked. The mutation never queues for
  later (it runs regardless of connectivity, so an offline send fails at once and is not replayed when the
  connection returns) and is never retried. One press sends at most one request.
- Every order mutation settle also refreshes the position, because a restock changes the position and not
  the order.
- The order detail is hosted by one canonical host, `apps/expo/src/orders/orderDetailHost/` (the deep link
  route and the Orders landing embed both use it; the earlier `orderDetailHost.tsx` file was removed in
  integration so no second host can shadow it). It mounts the screen only while the workspace selection is
  ready and the session has settled (not loading, refetching or failed) and reports the same user in
  `user.id` and `session.userId`; it is keyed by session, user, workspace, sorted role and API client, so any
  change remounts the screen and retires the old visit. **It passes the hard-false `RETURN_STOCK_ENABLED`**,
  so in both paths the stock record is not read and restock is not offered. The earlier opt-in that turned
  the record on from the host is deliberately not carried over; see `embeddedOrderDetailHost.md`.

## Server read binding

The read binds the session user (`actorUserId`) to the workspace member snapshot: the member row is
looked up by workspace and user, so a substituted, rebound or malformed actor is refused (403). The
`private, no-store` header is set before authentication, so refusals are never cached either.

## Known gaps (not decided here)

- Return steps have no client version precondition; a stale tab gets the server's transition refusal.
- A line can be restocked once. Restocking part of a line ends that line; the rest is not put back.
- Closing before restocking ends the restock window (the server refuses a fresh restock on a closed
  return). The card says so, and the policy is unchanged.
- A refund is never created by a return or restock. Refunds stay in the payment ledger (P0-12).
- No queue view of returns needing action yet.
