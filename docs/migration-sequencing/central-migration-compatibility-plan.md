# Central migration integration compatibility plan

Status: pre-flight, docs only, read-only evidence. Written 2026-12-31 against main
`038a9439a8daaf5422e5ed5b1509b0f5cc953bbd` (tree `9afa73f0fce1224ea302104d2f7ed879a28434f7`).

This plan **assigns no migration number permanently**. It records what each candidate adds, where they
collide, and what the person who merges each one must do. The actual merger assigns the next number
**after** the preceding merge lands, against the main of that moment. It makes no product, legal or
retention decisions; open ones are listed as blockers.

Nothing here was applied. No migration, snapshot or journal file was edited, no database was touched, and
no test that applies migrations was run. All evidence below comes from Git objects.

## 1. Verified baseline on main

- Latest journal entry: `idx 22`, tag `0022_stock_history_keyset_indexes`, `when 1798622122970`. Journal blob
  `88e607e4670c`.
- Latest snapshot: `drizzle/meta/0022_snapshot.json`, `id 4e9688e1-4174-4b41-acd6-0d9f30af686c`,
  `prevId ccb2984f-30cb-4010-a75a-de804cd6ac25` (the 0021 snapshot). 44 tables.
- Files (all under `packages/database/drizzle/`): `0000_better_auth.sql` … `0022_stock_history_keyset_indexes.sql`,
  `meta/0000_snapshot.json` … `meta/0022_snapshot.json`, `meta/_journal.json`. Drizzle config:
  `packages/database/drizzle.config.ts` (`out: ./drizzle`, schema `./src/schema/index.ts`).
- Tooling: `drizzle-orm 0.45.4`, `drizzle-kit 0.31.11`; `pnpm db:generate` / `pnpm db:migrate`.
- Every candidate's parent chain is the main 0022 snapshot, so **no candidate has a 0024 or later**. No other ref
  (local or remote) carries a migration above 0022 beyond the branches in section 2.

## 2. Candidates inspected (Git objects only)

All five claim the same number and the same parent. Blob IDs are the first 12 characters.

| Candidate                    | Commit (full)                              | Journal tag                             | `when`        | Snapshot `id` (prevId = main 0022)     | SQL blob       | Snapshot blob  |
| ---------------------------- | ------------------------------------------ | --------------------------------------- | ------------- | -------------------------------------- | -------------- | -------------- |
| Assignment revision          | `064e8ffae53e63c9c0480d6319eb1e1b8ed3a751` | `0023_inbox_assignment_revision`        | 1798664071624 | `7188d4e5-eef4-4141-ac91-ef56334a5d65` | `972cd9af1c80` | `753a0a60cb80` |
| Invoices (chain held)        | `261c26a0ee29bd6763a9108a4c10f0739b2aa2f7` | `0023_invoices`                         | 1798655273019 | `9dad9096-fe91-4ae7-bbef-f0c8e9d5d93c` | `1499135ace7e` | `82deabb61855` |
| Named customer create (held) | `f7f1a24c1895821d3e9a6aac266f51407cc73a36` | `0023_customer_create_requests`         | 1798625722970 | `e90fe0d3-6389-4297-8eee-250c97bd00fa` | `6229f992faca` | `9fef049415a4` |
| Variant update               | `ca3afc24efdd6cbe4c27a090cbb317a2f86688e1` | `0023_variant_update_requests`          | 1798708522970 | `fdfffabf-9bc2-45b1-a035-fec98c9693c6` | `0bcd7b6d71a5` | `300c0b222077` |
| WhatsApp connect actor user  | `7b4262410b03823902755315baeead6ce0990610` | `0023_inbox_connect_attempt_actor_user` | 1798668727923 | `3ff0a53c-ebae-4d87-ab96-4a1f92139549` | `8f0b256ddfd6` | `f32fa5894632` |

Merge bases with main differ per candidate (`6221230b8`, `7c277079a`, `6832b7e76`, `7c277079a`, `c1f1d7630`), so each
is based on an older main; 150 to 295 files have moved on main since. **None of that drift touches
`packages/database`**, so the database paths still apply cleanly in principle, but each must be rebased.

Later branch tips exist for three of them. Their migration SQL, snapshot and journal blobs are byte-identical
to the commits above, which is a fact observed here and not a reason to prefer a tip:

- Invoices tip `e74674a` (1 commit ahead of `261c26a`).
- Variant tip `2bbca55` (1 commit ahead of `ca3afc`).
- Customer tip `cbd996a` is **not** a descendant of `f7f1a24`. It is a rebased copy (10 commits ahead, 2 behind)
  with identical migration blobs.

**Invitation:** no committed checkpoint exists on any ref. It is unavailable here, and any migration it needs is
unknown. Re-run this comparison when it has a committed checkpoint. It would be a sixth claimant.

## 3. What each migration does

| Candidate  | Adds                                                                                                                                                                                                                                                                                                                         | Depends on (verified on main 0022)                                                                                                                                                                             | Touches existing table?                                                              |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Assignment | `inbox_conversations.assignment_revision integer not null default 0`; check `inbox_conversations_assignment_revision_valid (>=0)`; function `inbox_conversations_bump_assignment_revision()`; `BEFORE UPDATE` trigger `inbox_conversations_assignment_revision`                                                              | `inbox_conversations.assignee_member_id`. No other trigger on `inbox_conversations` exists on main.                                                                                                            | Yes, ALTER (rewrites no data, default 0)                                             |
| WhatsApp   | `inbox_connect_attempts.actor_user_id uuid` (nullable); FK `inbox_connect_attempts_actor_user_id_users_id_fk` to `users(id)` `ON DELETE set null`                                                                                                                                                                            | `inbox_connect_attempts` (0013), `users`                                                                                                                                                                       | Yes, ALTER                                                                           |
| Customer   | Table `customer_create_requests` (pk `workspace_id, idempotency_key`; unique `workspace_id, customer_id`; checks on key format and 64-hex `request_hash`); RLS on; FKs to `workspaces` and `customers(workspace_id,id)`, both `no action`                                                                                    | `customers_key_0` = `(workspace_id, id)`                                                                                                                                                                       | No                                                                                   |
| Variant    | Table `variant_update_requests` (pk `workspace_id, idempotency_key`; checks on key format, hash, `resulting_version >= 2`); RLS on; FKs to `workspaces` and `product_variants(workspace_id,id)`, both `no action`                                                                                                            | `product_variants_key_0` = `(workspace_id, id)`                                                                                                                                                                | No                                                                                   |
| Invoices   | Tables `invoice_counters` and `invoices` (immutable snapshot, generated `invoice_number`, five unique keys, ten checks, RLS on); functions `allocate_invoice_sequence`, `invoices_match_order`; triggers `invoices_append_only` (reuses `order_history_reject_change`, 0016) and `invoices_match_order`; FKs all `no action` | `order_history_reject_change()`; `orders` columns `version, status, currency, order_number, fulfilment_method, ship_*, line_count, notes`; `order_items` line columns; `workspace_members.removed_at, user_id` | No (read and share-lock `orders`, `order_items`, `workspace_members` at insert time) |

## 4. Collisions and overlap

### 4.1 Real collisions (certain)

1. **Number and tag.** All five use `0023`. Exactly one can keep it.
2. **`meta/_journal.json`.** All five append after the same `idx 22` line, so the second and later merges
   conflict textually.
3. **`meta/0023_snapshot.json`.** Same path, five different contents (add/add conflict).
4. **Snapshot parent chain.** All five have `prevId = 4e9688e1-…` (0022). Drizzle expects a linear chain. At most
   one of them can be correct as-is; every later one needs `prevId` = the previous snapshot's `id`.

### 4.2 Silent hazard: `when` must increase in apply order

`drizzle-orm 0.45.4` `PgDialect.migrate` reads only the newest row of `drizzle.__drizzle_migrations` and runs a
migration only if `lastApplied.created_at < migration.folderMillis`. Journal `when` is that value. The candidates'
`when` values in ascending order are:

`customer 1798625722970` < `invoices 1798655273019` < `assignment 1798664071624` < `WhatsApp 1798668727923` <
`variant 1798708522970`.

If assignment merges first and an already-upgraded database has recorded `1798664071624`, a later-merged
candidate whose `when` is lower (customer, invoices) is **skipped without an error**. A fresh test database
applies everything and will not show it. **Rule: at each merge, set the entry's `when` strictly above the
current maximum on main**, whatever order the merges take.

### 4.3 Snapshots are not interchangeable

Each candidate's snapshot is main 0022 plus only its own delta (verified: customer adds one table, invoices two,
variant one, assignment one column and one check, WhatsApp one column and one FK). A snapshot renamed to
0024 would lack the earlier merged candidates' tables, and the next `drizzle-kit generate` would try to create
them again. **Every merge after the first needs a regenerated snapshot**, not a rename.
Functions and triggers are not tracked in snapshots, so the assignment and invoice triggers are visible only in
the SQL files.

### 4.4 Table overlap

None of the five touch the same table or constraint name. No candidate depends on another candidate's objects.
So the SQL itself is order-independent. Order matters only for numbering, `when` and the snapshot chain.

### 4.5 Source-file overlap (collision locks per `docs/module-pr-roadmap.md` §2)

| File                                                                  | Candidates touching it                                                                           | Expected conflict                                                |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `packages/database/src/schema/index.ts`                               | invoices, customer, variant                                                                      | Adjacent export lines                                            |
| `packages/database/src/index.ts`                                      | customer, variant                                                                                | Adjacent export lines                                            |
| `packages/database/src/schema/inbox.ts`                               | assignment (two hunks near L319, L359), WhatsApp (import near L20, hunk near L791)               | Different hunks, so likely clean. Not merged here, so unverified |
| `packages/contracts/src/index.ts`, `packages/api-client/src/index.ts` | assignment, customer, variant, WhatsApp (contracts and api-client); invoices does not touch them | Barrel conflicts                                                 |
| `apps/api/src/app.ts`                                                 | assignment, customer, variant                                                                    | Route mounting                                                   |
| `apps/api/src/index.ts`                                               | variant                                                                                          | Wiring                                                           |

Literal `0023` appears outside `drizzle/` in `apps/api/__tests__/db/inboxAssignmentRevisionMigration.test.ts`
(describe title), `apps/api/__tests__/db/customerCreate.test.ts:487` (describe title) and
`apps/api/src/modules/invoices/constants.ts:27` (comment). These are labels only, but they go stale on renumber.

Existing migration tests on main truncate the journal by `idx`/tag (for example `idx <= 20`, `idx <= 22`), so
appending new entries does not change them.

## 5. Per-candidate risk register

Format: risk, then what the merger should check. Items marked **BLOCKER** need a decision this plan does not make.

### 5.1 Assignment revision (064e8ff)

- Backfill: none needed. Existing rows take `assignment_revision = 0`. A `NOT NULL DEFAULT 0` ADD COLUMN is
  metadata-only on current PostgreSQL, but the added check constraint validates all rows and takes a lock on
  `inbox_conversations`. Check the table size in the target environment before applying.
- Idempotency: not re-runnable. The column, check, function and trigger are created without `IF NOT EXISTS`
  (same for every candidate).
- Rollback: drop trigger, function, check, column in that order. Dropping the column discards revisions, and a
  later re-add restarts at 0, so a client compare-and-set holding an old revision could match by coincidence.
- Trigger runs on every UPDATE of `inbox_conversations`, including inbound-message writers. Confirm no writer
  relies on setting `assignment_revision` itself; the trigger overwrites it.
- Privacy: none new (a counter).
- Sequencing note: the stated plan is that this is tentatively first and only after the UI P1 is corrected. That
  gate is outside this evidence and was not verified.

### 5.2 WhatsApp connect actor (7b42624)

- Backfill: existing attempts get `actor_user_id = NULL`. The service (`connect/attempts.ts` L66) filters
  `actor_user_id is not null` and `authorizeActor` returns false for a null actor, so legacy open attempts become
  unreachable. They fail closed and the seller must restart connect. Confirm that is acceptable for any attempt in
  flight at deploy time. No backfill is attempted, and none is safe to guess.
- Privacy: the FK is `ON DELETE set null`, so deleting a user drops the actor link and keeps the attempt row.
  Confirm this matches the intended account-erasure behaviour.
- Rollback: drop the FK and column. Loses the actor binding, so code that requires it must be rolled back first.
- Table overlap with assignment: same file `inbox.ts`, different tables.

### 5.3 Named customer create (f7f1a24), held

- **BLOCKER: retention and crash recovery.** The request table keeps `customer_id` under a `no action` FK. A
  customer cannot be hard-deleted while a request row exists, so erasure needs an explicit ordering or a
  governed pathway. The commit subject mentions "refuse erased replay", but the SQL does not by itself define
  erased-customer behaviour. A search of `apps/api/src` and `packages/database/src` on main found no customer erasure executor, only a
  read-only impact preview in `orderErasureImpact.ts`, so the policy appears undecided.
- Privacy: the table stores an idempotency key, a request hash and a customer id, not names. Review what the request hash covers.
- Rollback: `DROP TABLE` loses replay protection for in-flight retries. Safe only when no client retries remain.
- Idempotency of the service is out of scope here. The pk `(workspace_id, idempotency_key)` is the existing
  pattern from `product_create_requests` (0017).
- The customer tip `cbd996a` resolves a `#98` export collision in `database/src`. Re-check the barrel when rebasing.

### 5.4 Variant update (ca3afc)

- Rollback: `DROP TABLE`. Replay protection for earlier requests is lost.
- Backfill: none.
- Wider integration: commit `546481f` is a staged integration touching the barrels and API wiring, which is the
  widest collision-lock footprint of the five (section 4.5).
- `no action` FK to `product_variants` blocks hard-deleting a variant that has a request row. Same pattern as
  `product_create_requests`; confirm variants are archived, not deleted.

### 5.5 Invoices (261c26a), held

- **BLOCKER: legal retention period.** The SQL comment states the invoice retention period must be confirmed
  first, and refers to the pre-live retention and erasure blocker in `docs/order-management/01-domain-spec.md`.
  This plan does not guess it.
- Privacy: `invoices` stores `customer_name`, `shipping_address` (jsonb, recipient name and phone) and the
  seller tax id and email, as a permanent snapshot. Combined with `invoices_append_only` (rejects UPDATE and
  DELETE; the SQL provides no bypass path) and `no action` FKs to `orders`, `workspaces` and `users`, a customer
  erasure request or workspace teardown **cannot** be executed against these rows. Do not merge before the
  retention and erasure pathway is decided.
- Rollback: a trigger blocks DELETE, so data cannot be cleared by rows. Rollback means `DROP TABLE`, which
  destroys issued legal records. Treat the migration as one-way in any environment with real invoices.
  `DROP FUNCTION` for the two functions follows the tables; `order_history_reject_change` belongs to 0016 and
  must not be dropped.
- Number gaps: `allocate_invoice_sequence` rolls back with the caller's transaction, so numbers are gap-free.
  That depends on the caller using one transaction, so check any call path outside it.
- Lock behaviour: `invoices_match_order` share-locks the member, order and all lines on every insert. Expect
  contention with concurrent order edits.
- Backfill: the migration creates no invoice rows for existing orders.
- Interaction with 0021: the trigger reads `fulfilment_method` and the `ship_*` columns, so it needs 0021 and
  later orders changes to stay compatible. A future rename of those columns would make the trigger fail at insert time, since it lists columns by name.
- The invoices tip `e74674a` adds one commit; its migration blobs are unchanged.

## 6. Tentative sequence (not assigned)

The SQL is order-independent (section 4.4), so order is a readiness question. Suggested, not binding:

| Position | Candidate              | Reason, and gate                                                                                 |
| -------- | ---------------------- | ------------------------------------------------------------------------------------------------ |
| 1        | Assignment revision    | Additive, smallest blast radius. Gated on the UI P1 being corrected, which is not verified here. |
| 2        | WhatsApp connect actor | Additive nullable column; legacy attempts fail closed (5.2).                                     |
| 3        | Variant update         | New table only. Widest barrel footprint, so merge when the shared files are quiet.               |
| 4        | Named customer create  | New table only, but held on retention and crash recovery.                                        |
| 5        | Invoices               | Held on legal retention. One-way migration with permanent personal data.                         |

Held items go last so that a hold never leaves a reserved gap. **Do not reserve numbers.** If a position slips,
the next ready candidate takes the next number. Whichever candidate merges first takes `0023`. The rest take the
next free number on the main of that day.

## 7. Per-merge checklist for the merger

Run these steps for each candidate, after the previous one has merged and from the then-current main. This plan
does not perform them.

1. Re-read main's journal and confirm the latest `idx`, tag and `when`.
2. Rebase the candidate on that main. Expect add/add conflicts on the journal and on its snapshot; resolve the
   journal by keeping main's entries and appending the candidate's.
3. Renumber the SQL file and the journal `idx`/tag to the next free number. The SQL body should not change. Record
   before and after blob IDs to show it did not.
4. Set the journal `when` strictly above main's current maximum (section 4.2).
5. Regenerate the snapshot from the merged schema so it contains every previously merged table, with a fresh
   `id` and `prevId` equal to the previous snapshot's `id` (section 4.3). Then confirm `drizzle-kit generate`
   reports no further change. Never hand-edit generated files (`docs/unified-inbox/05-implementation-tasks.md`).
6. Update the stale `0023` labels in section 4.5.
7. Resolve barrel and route conflicts in the shared files, keeping both sides.
8. Apply to a **disposable** database only, check the upgrade from the previous number, and check the
   already-applied case: a database at the previous head must pick the new migration up, which depends on the
   `when` rule.
9. Get explicit approval before any shared or production database is touched.

## 8. Gaps and blockers

Blockers (decisions needed, none made here):

- Legal retention period for invoices, and the erasure/teardown pathway for append-only invoice data (5.5).
- Customer-create retention and crash-recovery policy, including how a customer with request rows is erased (5.3).
- Whether failing closed on legacy WhatsApp attempts is acceptable at deploy time (5.2).
- The UI P1 correction that gates the assignment migration (5.1).

Gaps in this evidence:

- Invitation: no committed checkpoint was found, so it is not compared.
- Nothing was applied, so lock time, row counts and trigger behaviour under load are untested here. Statements
  about them come from reading the SQL.
- Merge conflicts in `inbox.ts` and the barrels were predicted from hunk positions, not by merging.
- Rebases onto current main were not attempted; only the database paths were checked for drift.
- Candidates were read at the named commits. Branch tips for three of them are newer and only their migration
  blobs were compared.
- Counts such as "44 tables" and "150 to 295 files" come from Git commands run on 2026-12-31 and will change.

## 9. Evidence commands (read-only)

Re-runnable from any checkout that has the objects:

```text
git show 038a9439a8da:packages/database/drizzle/meta/_journal.json
git show <commit>:packages/database/drizzle/0023_<name>.sql
git show <commit>:packages/database/drizzle/meta/0023_snapshot.json
git merge-base <commit> 038a9439a8daaf5422e5ed5b1509b0f5cc953bbd
git diff --name-only <merge-base> <commit> -- packages/database
```
