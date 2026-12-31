# Embedded order detail host

The order detail is reached two ways: the `/orders/:orderId` route and the detail opened inside the Orders
landing. Both now go through `GuardedOrderDetail` in `apps/expo/src/orders/orderDetailHost/`.

## What the host guarantees

- **Route:** `OrderDetailHost` reads nothing until the workspace selection is ready and the session is settled
  and coherent (not pending, refetching or errored; `session.userId` equals `user.id`). Any change of session,
  user, workspace, permissions, API client or order id retires the instance, and private detail and payment
  history caches are removed on a readiness outage and on unmount.
- **Landing:** the detail is hosted inside the existing authorization visit, so a readiness outage unmounts it
  and drops the selection. Its back and access-lost callbacks do nothing unless both the detail instance and
  the landing visit are still live.
- **Retained callbacks:** a handler kept from a retired instance cannot navigate, refetch the list or refresh
  workspaces.
- **No new action:** the host adds no order, return or restock control. What the detail offers comes unchanged
  from `@repo/orders` and the member's permissions.

## Single canonical host and the return stock record

The staged Returns work (`df683bcd`) added its own host file, `apps/expo/src/orders/orderDetailHost.tsx`, next
to this directory. Both resolved from `@/orders/orderDetailHost`, so the integration keeps this directory as the
only host and removes that file. The pieces worth keeping moved in: the `orders.read` denied state, the
waiting state (`order-detail-host-waiting`, `order-detail-host-denied`) and its host test, now under
`__tests__/orders/orderDetailHost/`. Its duplicate `buildOrderDetailHostKey`, `identifyClient` and strings
objects were dropped.

The host passes `RETURN_STOCK_ENABLED`, which is **hard-false**, to `OrderDetailScreen` for both paths. The
detail then shows the plain "not available in this view yet" return card, reads no return position and
cannot restock. This differs on purpose from the Returns branch, whose host passed `returnStockEnabled`
as true. Turn it on only with central verification of the position read, the restock dispatch and a
durable receipt, in the same change that decides the manual order create recovery blocker.

## Mutations

Order mutations in `@repo/orders` use `networkMode: 'always'` (no paused or delayed dispatch while offline) and
check the sending scope in `useOrderMutationGuard` before any request and again before refreshing, so an answer
that returns after a scope change refreshes nothing. This host leaves those guards as they are. The manual
create flow re-reads the write capability with `networkMode: 'always'` immediately before a write and is
hard-off; see `manualOrderCreateRecoveryBlocker.md`.
