# Private order search

Use POST /api/workspaces/:workspaceId/orders/search with a JSON body containing search
(3 meaningful letters/digits, maximum 128 characters) and the legacy exact filters/limit/cursor.
The GET list remains unchanged. The body-only route is non-mutating, private/no-store; do not
log the body or add request search terms to persistent telemetry. The response has the same
strict list item shape, never returning customer contact data or matched text.

Search is case-insensitive literal substring. Number/SKU/title use existing stored snapshots,
not mutable catalog names; customer criteria use only current non-erased customers, and only
with inbox.read (the existing customer visibility permission; no customers.read exists).
Phone-like text ignores common formatting and uses the current normalized E.164 value. It never
searches retained legacy shipping-address snapshots. The SQL uses a scoped union of candidate
order IDs followed by a semijoin, exact filters, keyset ordering and limit; multiple matching
lines or fields do not duplicate an order. The separate v2 cursor is scoped to workspace,
member, user, permissions and search/filter digest; the old GET v1 cursor stays intact.

The custom migration adds pg_trgm indexes using the extension's actual schema (as inbox search
does), with active-only customer partial indexes and no new PII projection. Existing exact
B-tree keys remain. Index build should be scheduled appropriately for production data volume.
This standalone migration is numbered 0019 on main 54f150b; rebase/renumber against the separate
offline-fulfilment phase-1 migration when integrating. No production writes or migration
execution are enabled by this change.
