# Customer order erasure impact preview

The internal `previewCustomerOrderErasure` service is preparatory and read-only. It accepts the user ID and workspace membership from verified
server middleware, plus a validated customer ID. Both the permission grant and the role
matrix must authorize `customers.erase`. Its single SELECT rechecks active membership,
workspace, user and role, and scopes the customer and each linked order row by workspace.
Missing and other-tenant customers have the same result.

The output counts: orders, actual immutable shipping snapshots (courier and local delivery have an address; pickup and counter have none), orders
with a non-null note or internal note (separate counts), order-line snapshots, payment
ledger entries, and payment entries with a reference that may require personal-data
review. No identifiers, text, addresses, prices, amounts or payment reference values
are returned. These counts do not classify the contents of free-text fields. The customer
row is considered even if already marked erased, because historical order records may
still carry personal data. No invoice or refund-specific table beyond the payment ledger
exists in this schema.

A preview does not grant permission to execute erasure, even when counts are zero.
Orders still block erasure as specified in [the domain spec](01-domain-spec.md#retention-and-erasure-pre-live-blocker).
Before any live seller data is stored, a governed and audited redaction/retention pathway
and a confirmed legal retention period for financial records remain required. This
preview makes no changes to the existing write gate, triggers or migration roles; it
does not run inbox erasure or change provider-held data.

## HTTP read, client and review UI

The service is exposed by one read-only endpoint,
`GET /api/workspaces/:workspaceId/customer-privacy/:customerId/erasure-impact`
(`apps/api/src/modules/customerPrivacy`). It sits outside the customer directory's own routes and
is mounted separately in `createApp`. The session, active membership and the `customers.erase`
permission (owner and admin only, from the role matrix) are checked before the service runs, and
the service rechecks membership, role, workspace status and customer scope in its single SELECT.
The response is the strict `customerErasureImpactResponseSchema`: the seven counts above,
`orderHistoryBlocksErasure`, `execution: "not_supported"` and
`financialRetentionPolicy: "unresolved"`, and nothing else. It is `private, no-store`, takes no query
string or body, and no other method is routed.

| Case                                                                                     | Status                      |
| ---------------------------------------------------------------------------------------- | --------------------------- |
| No session                                                                               | 401                         |
| Not an active member of the workspace, removed member, workspace being deleted           | 404                         |
| Active member without `customers.erase` (moderator, agent)                               | 403                         |
| Customer missing, malformed, in another workspace, or a stale role caught by the service | 404, the same body for each |

`getCustomerErasureImpact` in `@repo/api-client` validates the answer strictly. The review UI,
`CustomerErasureImpactReview` in `@repo/orders` (`src/customerPrivacy`), is bound to one
authenticated visit: the actual user, session, the user that session belongs to (which must match),
API client, workspace, permission set and customer, plus a readiness flag from the host. It follows the private read visit used by the inventory and
orders screens: any change of those starts a fresh visit that shares no counts, cache entry or
handler with the last; nothing is requested or shown until the session is ready and the member holds
`customers.erase`; a read starts, refreshes and is accepted only while the visit is mounted, ready
and unrefused; and a 401, 403 or 404 latches the visit, hides and removes the counts at once and
tells the host once, until a verified fresh scope replaces it. A host that owns the visit for its
other private reads passes it as `authorizationVisit`, so a refusal here also refuses the host's
visit and one the host already took hides the review; without it the review keeps its own latch. It keeps nothing (no stale time, no
cache time, no retry). It shows the counts, the order-history block and that the retention period is
unconfirmed. It has no erase, confirm or delete control, and no customer name, contact detail,
address, note, amount or reference is returned or rendered. It is a component for the customer
profile to host, which passes the real session id and readiness; this change adds no route to the
Expo app.

This does not resolve the retention policy, run erasure, or change any write gate.
