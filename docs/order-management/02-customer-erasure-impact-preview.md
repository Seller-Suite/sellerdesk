# Customer order erasure impact preview

The internal `previewCustomerOrderErasure` service is preparatory, read-only and not
mounted as an HTTP route. It accepts the user ID and workspace membership from verified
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
