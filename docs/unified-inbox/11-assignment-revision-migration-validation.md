# Migration 0023 validation (assignment revision)

Validated 2026-12-31 for central integration. Migration `0023_inbox_assignment_revision` is the assignment slot and adds nothing else.

## Base and candidate

- Base: main `7450519c5707d417a832a4193c3e5fa8484d682a`, read-only. Its database journal ends at idx 22
  (`0022_stock_history_keyset_indexes`, `when` 1798622122970).
- Candidate parent: `f27b119567c7b3dbf4ba3aac72d75c73aeb16453`, tree `2ff3c8efecd094d61b44164c73e5bd948924013a`,
  five commits above the base. The rebase touched no database, lockfile or package manifest file.
- Journal: idx 23 `when` 1798664071624, strictly above idx 22. Snapshot `0023_snapshot.json` has `prevId` equal to
  the id of the 0022 snapshot and differs from it only in `inbox_conversations`.

## What the migration does

- Adds `assignment_revision integer NOT NULL DEFAULT 0` and the check `inbox_conversations_assignment_revision_valid`
  (`assignment_revision >= 0`).
- Adds the BEFORE UPDATE row trigger `inbox_conversations_assignment_revision`. It sets the revision to the old value
  plus one only when `assignee_member_id` changes, and otherwise keeps the old value, so a direct write cannot move it.
  The function runs with `search_path = pg_catalog` and is not `SECURITY DEFINER`.

## Evidence

All runs used one disposable `postgres:17-alpine` container on a loopback port, created for this check and removed after.

1. Drizzle: `drizzle-kit generate` reported "No schema changes, nothing to migrate" and `drizzle-kit check` reported
   "Everything's fine".
2. Fresh candidate: migrations 0000 to 0023 applied to an empty database. The journal's last row has `created_at`
   1798664071624, and the column, check and trigger exist.
3. Upgrade from main idx 22:
   - A database was built from main's own migrations (23 rows, no `assignment_revision`, no trigger).
   - Four synthetic conversations were persisted by idx 22 SQL that never names the new column: unassigned, assigned,
     reassigned, cleared, plus status, priority, label and message-arrival updates.
   - The candidate folder was then applied. Only 0023 ran. The new journal row has `created_at` 1798664071624 and a hash
     equal to the SHA-256 of the SQL file.
   - All four existing rows backfilled to revision 0. A fingerprint of every other column was identical before and after.
4. After the upgrade, on the same persisted rows (10 checks, 0 failures):
   - Legacy writers (status, priority, labels, message arrival, no-op assignee write) leave the revision at 0.
   - A legacy INSERT without the column gets the default 0, assigned or not.
   - Assigning, reassigning and unassigning each add exactly 1, including on a backfilled row and alongside other column changes.
   - A direct revision write without an assignee change is ignored. With one, the revision still moves by exactly 1.
   - A negative insert is rejected (`23514`). A multi-row update bumps each changed row once.
     The same steps are committed as the test `upgrading 0022 to 0023 ... with persisted rows` in
     `apps/api/__tests__/db/inboxAssignmentRevisionMigration.test.ts`. Both that suite and the fresh-database suite run
     on copies of the migrations folder cut at idx 23 (idx 22 for the pre-state), never on the live journal's last entry,
     so a later 0024 or above cannot be applied or change the result. With a throwaway 0024 added, all six tests still passed.
     The test asserts exactly one new applied row (id 24, idx 23, tag `0023_inbox_assignment_revision`, `when`
     1798664071624, hash equal to the SHA-256 of the SQL file), that rows 1 to 23 are unchanged, and that the whole chain
     has contiguous ids, matching tags, timestamps and hashes, strictly increasing times and snapshot `prevId` links.
     The negative insert must fail with SQLSTATE `23514` on `inbox_conversations_assignment_revision_valid`, on the fresh
     and on the upgraded database.
5. The schema-only dump of the fresh database equals the dump of the upgraded one, and both journals are identical.
6. Scoped real-Postgres suites pass: `inboxAssignment`, `inboxAssignmentRevisionMigration`, `inbox`, `inboxRoutes`,
   `workspaces`, `workspacesSchema`, `workspaceMembers` and `workspaceMemberRoutes`. Against main, the only change under
   `apps/api/src/modules/inbox` and `packages/database/src` is the two schema lines (column and check), so `inbox` and
   `inboxRoutes` ran main's unchanged writer code on the 0023 schema.
7. Static and unit checks on the rebased tree: prettier on the changed files, `tsc --noEmit` and eslint for contracts,
   api-client, api and expo; jest for contracts (631), api-client (397), API assignment (47) and the Expo assignment
   sheet (87) all pass.

## Not covered

- No full aggregate run, no web or native device run, and the sheet is not mounted anywhere.
- No live, production or real data, and no shared database.
- Revalidate if the security change alters the lockfile or anything under `packages/database`.
