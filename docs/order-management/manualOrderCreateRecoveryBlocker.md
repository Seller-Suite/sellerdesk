# Manual order create: runtime-unknown recovery blocker

Status: **blocked, default off.** The manual create flow is built and tested but is not reachable by any user.

## The problem

The create coordinator (`createOrderSubmission` in `packages/orders`) keeps its registry of unresolved
attempts **in memory**. That protects a single runtime only. When a request ends with an unknown outcome
(timeout, dropped connection, app killed mid-flight) the coordinator blocks the original customer until the
outcome is independently verified. After any of the following, that memory is gone:

- a browser restart or reload;
- a second tab;
- another device or another team member's session;
- a native app restart.

A second submit from a fresh runtime would then use a new idempotency key and could create a **duplicate
order** even though the first request may have succeeded. The server cannot tell the two requests are the
same intent.

## What is held back

| Control                                             | Where                                                           | Default     |
| --------------------------------------------------- | --------------------------------------------------------------- | ----------- |
| Server endpoint gate `ORDERS_MANUAL_CREATE_ENABLED` | `apps/api/src/env`, `POST /orders`, customer picker, capability | off (false) |
| Client mount `MANUAL_ORDER_CREATE_MOUNT_ENABLED`    | `apps/expo/src/orders/createOrderEntry/constants.ts`            | hard-false  |

The server gate is **independent** of `ORDERS_CREATE_ENABLED`, which still governs lifecycle, payment and
refund writes. With only `ORDERS_CREATE_ENABLED` on, `POST /orders` answers `503 service_unavailable`
before reading the body, and `canCreateOrder` stays false. Manual create opens only when both gates are on.

While the client mount is false the Orders route shows no Create order entry, reads no write capability,
opens no editor and sends no write, whatever the server reports.

## Exit criteria (all required before either is turned on)

1. **Durable intent that survives the runtime.** The server already stores the idempotency key with a
   request hash per workspace and replays the original result (200 `replayed`), so a retry with the _same
   key and payload_ is safe. The gap is on the client: the key and the unknown-outcome record live only in
   memory, so a restart, new tab or other device cannot find the key to retry with. A durable receipt must
   let any runtime recover the original key or an operation id for the intent.
2. **Operation reconciliation.** After an unknown outcome the client can ask the server whether the
   operation was created, from any runtime, using an identifier that survives restart (a server-issued
   operation id or a deterministic, durable client intent id). The answer must be authoritative, not
   inferred from a list read.
3. **Cross-runtime duplicate guard.** A new tab, device or restart cannot submit a second order for the
   same intent until the first is resolved as `verifiedNotCreated` or `verifiedCreated`.
4. **Recovery UI.** An explicit state for "outcome unknown, verifying", with no silent retry that changes the
   payload or key.
5. **Tests.** Server tests for key replay and conflicting payload; mounted tests for restart/new-tab
   recovery; the existing coordinator tests unchanged.
6. **Explicit approval** to flip `ORDERS_MANUAL_CREATE_ENABLED` per environment, then the mount constant.

Until then do not enable either control, do not add a client-side persistence workaround (a private payload
must not outlive its retired opening), and do not treat the in-memory coordinator as sufficient.
