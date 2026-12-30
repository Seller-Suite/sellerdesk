# Stock movement history: page token and index plan

Status: the additive stock-history indexes shipped in migration `0022` (#81), after fulfilment migration
`0021`. This reader change uses the row-value predicate verified in the
[historical index measurements](stockHistoryKeysetIndexes.md); it adds no migration.

## What the read does

`GET /api/workspaces/:workspaceId/inventory/stock-movements` reads `stock_movements`, newest first, ordered by
`(created_at desc, id desc)`. That pair is a total order: `created_at` is `timestamp(3)` (milliseconds) and the
id breaks ties. Every query is scoped by `workspace_id`.

| Query shape                  | Predicate                                                                 | Order                      |
| ---------------------------- | ------------------------------------------------------------------------- | -------------------------- |
| Unfiltered                   | `workspace_id = $1`                                                       | `created_at desc, id desc` |
| Date window                  | `workspace_id = $1 and created_at >= $from and created_at < $to`          | `created_at desc, id desc` |
| Variant                      | `workspace_id = $1 and variant_id = $2` (+ date window)                   | `created_at desc, id desc` |
| Product                      | join `product_variants (workspace_id, product_id)` then the movements     | `created_at desc, id desc` |
| Next page (any of the above) | the shape above plus `(created_at, id) < ($time::timestamptz, $id::uuid)` | `created_at desc, id desc` |
| Anchor check                 | `workspace_id = $1 and id = $anchor` plus the same filters                | none, at most one row      |

## Indexes and measured scope

- `stock_movements_idx_2 (workspace_id, created_at desc, id desc)`: workspace and time-window ordering.
- `stock_movements_idx_3 (workspace_id, variant_id, created_at desc, id desc)`: variant ordering, including ties.
- `stock_movements_idx_1` is retained unchanged; the older index does not match the complete reader order.
- `stock_movements_key_0 unique (workspace_id, id)` supports anchor lookup.
- `product_variants_idx_1 (workspace_id, product_id)` supports filtering the variant list for a product.

The #81 synthetic measurements found that the old OR condition was a filter on an ordered index scan: a deeper
page discarded more preceding rows. The same indexes accepted a tuple comparison as an index condition in the
tested unwindowed deep-page queries. Both columns are non-null, and both are ordered descending. Consequently the
tuple predicate is equivalent to `created_at < $time OR (created_at = $time AND id < $id)`. The actual reader now
uses that tuple bound with explicitly typed parameters from a verified anchor. Tenant, product, variant and
half-open time filters remain conjunctive; the same selection is used for anchor verification.

These measurements were on 300,000 synthetic rows with a warm cache, not the complete joined endpoint or a
production workload. They do not establish product-filter plans, generic prepared plans, or production timing.
Do not infer a speed guarantee or actual heap-row counts for the full joined reader. The migration was additive;
no indexes are created or removed by this reader change.

## Verification before rollout

1. Run the existing real-Postgres test suite (`pnpm --filter @repo/api test:db`) with the migrations applied. Exercise actual composed
   endpoint pagination with tied timestamps, product/variant/time filters together, tenant distractors, and
   inclusive/exclusive date boundaries.
2. On an appropriately sized disposable synthetic database, run natural `EXPLAIN (ANALYZE, BUFFERS)` of the actual
   joined endpoint query for first and shallow/deep next pages, including the product-filter shape and dense ties.
   Inspect the index conditions, filters, rows removed by filter, sort, buffers and representative generic plans.
3. Assess representative data sizes and workload, including the migration's index-build write locking, before
   enabling at scale. Keep planned rollout decisions separate from this read-only change.

## Page token (for reviewers)

The cursor is an opaque, versioned, URL-safe token of at most 256 characters, built by the server from the last
row of a page. It is bound to the workspace and to the normalised product, variant, `from` and `to` filters, and
carries an integrity tag (a truncated SHA-256 over those values and the anchor, with a fixed domain string). It is
an unkeyed checksum, not cryptographic authentication or proof of server issuance: anyone with the inputs can
recompute it. Authorization comes from checking the exact user, member and workspace in the database, applying
the requested filters within that workspace, and checking the anchor independently. A token is accepted only if
it decodes, its checksum matches the request and its anchor row still exists in that same selection with
the same millisecond time. Every refusal gives the same answer.

Known edge: a row whose transaction started before the anchor's time but committed after the reader passed it
appears behind the cursor and is not seen by that walk, because `created_at` is the transaction start time. A
fresh walk shows it. Fixing that needs a commit-ordered sequence on the ledger and is out of scope.
