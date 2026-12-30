# Stock adjustment rollout and runtime limitation

Manual stock adjustment is staged off at three independent layers. None of them is turned on by this change.

## Gates

- **Server gate.** `STOCK_ADJUST_ENABLED` (default `false`, in `apps/api/.env.example` and `turbo.json` `globalEnv`) gates `POST /api/workspaces/:workspaceId/products/variants/:variantId/stock-adjustments` and the `canAdjustStock` capability. It is independent of `CATALOG_WRITES_ENABLED` and `ORDERS_CREATE_ENABLED`. Turning product creation on never enables stock adjustment, and turning stock adjustment on never enables product creation. With the gate off, an owner or admin gets `503 service_unavailable` before the key or body is read, and no stock or movement row changes.
- **Capability.** `canAdjustStock` is `STOCK_ADJUST_ENABLED` and a valid workspace currency and `products.write`. It is advisory, never authorization; the route rechecks everything.
- **Client mount.** `STOCK_ADJUSTMENT_MOUNT_ENABLED` in `apps/expo/src/inventory/constants.ts` is a hard `false`. The Inventory route offers no adjust action and reads no capability. The guarded dialog, coordinator and per-submit proof remain in the repository and are exercised by tests that opt in.

## Runtime limitation (why it stays off)

A request whose response was lost may have committed. The client keeps an opaque unresolved-attempt marker (account, workspace, variant) in memory, and it blocks fresh adjustments while the page lives. A web reload, a new tab or an app restart loses that marker, and the idempotency key is not kept anywhere, so a fresh key could apply the same adjustment twice.

The existing schema cannot close this gap by itself. `stock_adjustment_requests` is keyed by workspace and idempotency key and stores the request hash and movement id; it holds no pending intent, and the movement rows carry no key. A lookup by key works only for a caller that still has the key. Without a new durable, server-scoped, opaque intent record (a migration needing approval) or a persisted client key, there is no safe, complete lookup. Persisting anything that holds a reason or quantity on the client is not acceptable.

## Before activation

1. Add authoritative reconciliation: either a server-scoped opaque intent recorded before the write and resolvable afterwards, or an approved persistent client key with the same privacy bar. It must hold no reason, name or other personal data.
2. Show the original movement to the seller so an unresolved attempt can be verified and cleared.
3. Flip `STOCK_ADJUSTMENT_MOUNT_ENABLED` and `STOCK_ADJUST_ENABLED` together, in a disposable configuration first. Do not use live seller data or production until governance is approved.
