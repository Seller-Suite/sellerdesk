# Staged same-device ledger recovery

The actual `PaymentCard` accepts an explicit registered controller for a staged host. Every
existing production caller omits it and retains the legacy controls unchanged. A staged
host passes `null` when its recovery adapter is unavailable, not `undefined`. A controller
for another order, user or workspace is also refused. No production route supplies this prop.

Create one controller per exact order opening, requiring the shared guarded root/device store factory (no raw backend fallback) and
captured monotonic root, member, selection, focus, connection and staged capability proof.
`canDispatchKind` must check the exact current staged new-write capability for the specific
payment or refund kind, independently of legacy capability. `canResolveKind` is the
separate current resolution authorization, retained while new dispatch is disabled. Serial integration must use the same root binding store for reservation and its one-shot prepare grant (per kind), and preserve this controller's receipt-reader checks. The staged transport must check the supplied
current guard before credentials, dispatch, and response decode. A new opening replaces
the controller and clears the prior private draft. Both forms share the controller.

The existing canonical ledger input hash includes workspace, acting member, order, amount,
method, kind and normalized reference; only a securely generated operation ID and salted
fingerprint pair persists. The dispatch result is an acknowledgment, not business data.
The local ACK validation matches the staged transport's exact shape; once that shared
contract is available the adapter should use its canonical schema as well. A contradictory
status after an observed exact ACK blocks and retains the slot. Only authoritative exact
terminal status and same-record CAS clear it. Fence is explicit and requires an exact current
pending receipt, followed by another status check. Ineligible, corrupt, changed or unknown
slots block both forms; no legacy fallback, automatic replay or clearing on network errors.

After a terminal answer the host requests a fresh canonical order opening; the controller
cannot submit again. A restored token lacks an order identity, so its receipt is described
as an earlier payment or refund, not as this selected order's result. This MVP does not
promise cross-device/team deduplication or infer the absence of a server receipt from missing
storage after an observed reservation. Complete app-data deletion is not distinguishable
from a fresh install by the pair alone. No retention, policy, rollout, or provider changes.
