# Central migration test harness

Companion to [central-migration-compatibility-plan.md](central-migration-compatibility-plan.md). It records what the
test-only harness checks, how to run it, and what it does not do. It assigns no migration number. The migrations
treated as agreed are the ones that have **actually merged on main: 0023 (inbox assignment revision) and 0024
(WhatsApp connect actor)**. Nothing above 24 is agreed here.

## Scope and limits

- Test-only. It adds files under `packages/database/__tests__/` and `apps/api/__tests__/db/`. It does not edit
  `packages/database/drizzle/`, any schema file, `turbo.json`, the lockfile or any dependency.
- The central pull request integration owner keeps the real journal, snapshots, numbering and merge order.
- Read-only on Git. Candidate artifacts are read with `git archive` from exact commits into a temporary directory
  outside the worktree. No candidate worktree was opened or changed.
- No migration is applied by any test that runs by default. The one suite that applies migrations needs a loopback,
  disposable Postgres that you own, and it is not part of the default run.
- Candidate SQL and snapshots are **not** stored in the repository. The committed manifest holds only each
  candidate's journal entry, snapshot ids, file hashes and the names its SQL defines.
- No policy is decided here: retention, legal periods, erasure and privacy handling stay open blockers in the
  compatibility plan.

## Baseline read (the original, pre-merge reading at main `7450519`)

| Item                              | Value                                                                                        |
| --------------------------------- | -------------------------------------------------------------------------------------------- |
| Main                              | `7450519c5707d417a832a4193c3e5fa8484d682a`                                                   |
| Main journal head                 | `idx 22`, `0022_stock_history_keyset_indexes`, `when 1798622122970`                          |
| Main snapshot head                | `4e9688e1-4174-4b41-acd6-0d9f30af686c`                                                       |
| Assignment (since merged as 0023) | `6d7f4a23381abe2abfadd0fdcf138ef029e2878e`, descends from main (8 commits ahead, 0 behind)   |
| Its 0023 artifacts                | SQL blob `972cd9af1c80`, snapshot blob `753a0a60cb80`, `when 1798664071624`, id `7188d4e5-…` |

The database paths on main (`packages/database`) are identical to the evidence branch's, so the harness runs on the
same files that main has.

## Reconciliation to the actual chain at idx 24

Read from main `94810b1bb06842c1704079b1b91336b4427f696f` (the object was already local; no fetch was needed, and
`origin/main` equals it). Two of the staged candidates have since merged, and the harness now follows the real chain
instead of treating 0023 as the only agreed number:

| Idx | Tag                                     | `when`          | Merge commit                               | SQL vs the staged candidate                                | Snapshot                                   |
| --- | --------------------------------------- | --------------- | ------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------ |
| 23  | `0023_inbox_assignment_revision`        | `1798664071624` | `ece1a1c623c927150c3906761a630d9bec55a7ed` | byte-identical (`972cd9af1c80`), same `when`               | id `7188d4e5-…` kept, file content differs |
| 24  | `0024_inbox_connect_attempt_actor_user` | `1798694781949` | `388a2125aec8eabca3da97f93a3393acf5ff7d43` | byte-identical (`8f0b256ddfd6`), renumbered, `when` raised | new id `229be0dc-…`, parent `7188d4e5-…`   |

The 0024 `when` is above 0023's, as the `when` rule requires. No number above 24 is assigned or recorded anywhere in
the harness. The variant migration is a conditional draft held by its sole owner (candidate commit
`b7646c6dad9bf5d5db771543579165cc3db9c97a`). It is not approved and not merged, and this harness does not number it,
claim a slot for it or accept it. If and when it is approved and merged, the manifest and ceiling update
(`mergedChain.json`, the sources list in `realMergedChain.test.ts` and the fixed lists named under the owner
decisions) belong in that same migration's pull request, not in a separate one ahead of it.

The original `candidates.json` and its tests are preserved unchanged as the pre-merge record (their `whatsapp`
entry still claims idx 23 and stays `unapproved` there). The actual merges are recorded separately in
`mergedChain.json`, which the repo-folder checks now use as the ceiling. Of the unmerged candidates, `customer` and
`invoices` have a `when` at or below the real head's, so they would be skipped on a database already at 24 if they
shipped as they are; `variant` has a `when` above it. All three still claim idx 23 and a parent snapshot that is no
longer the head.

## Candidates read (exact commits, pre-merge record)

| Key         | Commit                                     | Approval    | Claims                                |
| ----------- | ------------------------------------------ | ----------- | ------------------------------------- |
| assignment  | `6d7f4a23381abe2abfadd0fdcf138ef029e2878e` | approved    | idx 23, `when 1798664071624`          |
| customer    | `cbd996ab1176ced72a9a9f0c6d698fa6869ece2d` | unapproved  | idx 23, `when 1798625722970`          |
| variant     | `d021f3c62ed91e5eb75cc0c793faed2a0701b092` | unapproved  | idx 23, `when 1798708522970`          |
| invoices    | `46ca4590809773731fd3e30ffb89add143d8b5ed` | unapproved  | idx 23, `when 1798655273019`          |
| whatsapp    | `bb48dc9db353322e20e68ce0e918c4d95e7fc523` | unapproved  | idx 23, `when 1798668727923`          |
| recovery    | none                                       | unavailable | no ref carries a migration above 0022 |
| invitations | none                                       | unavailable | no ref carries a migration above 0022 |

Their migration SQL and snapshot blobs are byte-identical to the ones recorded in the compatibility plan.

## What the tests check

Run from `packages/database` (see commands below).

| Test file                                                 | Needs                              | Checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `migrationSequencing/repoMigrationFolder.test.ts`         | nothing                            | Real folder: sequential idx, tag prefix, strictly rising `when`, linked snapshot chain, no orphan files. The real folder holds exactly the merged chain in `mergedChain.json` above 0022, with its exact entries, SQL and snapshots: a missing idx 23 or 24, or any extra entry, fails. Only a run that explicitly sets `MIGRATION_SEQUENCING_FOLDER` may use an older folder that stops short of the recorded head (never one with entries the record lacks). No unapproved candidate tag. The Drizzle reader sees the journal's `when` values. No candidate name already exists in 0000 to 0022.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `migrationSequencing/actualChain.test.ts`                 | nothing                            | The merged chain in `mergedChain.json` follows 0022 contiguously with rising `when` and a linked snapshot chain, and equals what the real folder holds. Each merged SQL equals its staged candidate's. For each real legacy cutoff (22, 23), cut from the real folder: a coherent chain with the recorded snapshot head, and a database there would apply every later real migration and skip none; a fresh database applies all in order. In the real folder it fails if the journal does not hold exactly the recorded head; only an explicit shorter alternate folder skips it. The unmerged candidates are stale on idx and parent, and customer and invoices would be skipped at the real head.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `migrationSequencing/realMergedChain.test.ts`             | `MIGRATION_SEQUENCING_ARCHIVES`    | `mergedChain.json` matches the archived main `94810b1b`. That chain validates, and the Drizzle reader sees 25 files. Merged SQL is byte-identical to the staged candidates'. Each unmerged candidate overlaid as claimed fails on idx and parent, and on `when` for customer and invoices. No unmerged candidate name is already defined in the real chain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `migrationSequencing/validatorDetection.test.ts`          | nothing                            | Synthetic folders prove each fault is detected: duplicate idx or tag, stale snapshot parent, `when` at or below the head, tag prefix, missing SQL or snapshot, reused snapshot id, orphan files. Name clashes for table, index, primary key, unique, function, trigger and column. Replay of deployments shows a late, low-`when` entry is skipped and stays skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `migrationSequencing/candidateManifest.test.ts`           | nothing                            | One approved candidate. Recovery and invitations recorded as unavailable. All five claim idx 23 and the same parent. No name clash between candidates. With the `when` values as shipped, customer and invoices are skipped if assignment applies first, and only 1 of the 120 shipping orders skips nothing. Raising each `when` above the head removes every skip.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `migrationSequencing/realCandidateOverlay.test.ts`        | `MIGRATION_SEQUENCING_ARCHIVES`    | Manifest matches the exact archived artifacts. Archived main stops at 22. The approved folder is one coherent chain. Each unapproved candidate overlaid as claimed on it fails on idx, parent and snapshot file name, and on `when` for customer and invoices. No name is shared with another candidate or already in main. Skipped when the variable is unset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/api/__tests__/db/migrationSequencingParity.test.ts` | disposable loopback Postgres       | A database built fresh at the real head and databases upgraded from each legacy cutoff (22 and 23) have the same catalog (columns, constraints, indexes, triggers, functions). Each legacy database records only idx 0 to its cutoff before the upgrade; afterwards all paths record the whole journal in order with its `when` values; the assignment revision and the WhatsApp actor column exist on every path; a second migrate adds nothing. With synthetic probe tables, the real migrator skips an entry whose `when` is not above the newest applied one, and applies it once it is. Fails, rather than skips, if the real journal lacks 0023 or 0024 under their actual tags; only a run with an explicit `MIGRATION_SEQUENCING_FOLDER` that lacks them skips it. The synthetic `when` suite is never skipped. Each database it creates is registered immediately after creation, before it is migrated. At the end it attempts to drop every database and remove every temporary directory it created; if any cannot be removed, the error names those exact databases and paths and nothing else, never a name pattern. (`createTestDatabase` cleans up its own failed creation, and a database that fails there is not named by this suite.) |
| `apps/api/__tests__/utils/disposeOwned.test.ts`           | nothing (default `apps/api` suite) | The cleanup helper the Postgres suite uses: every owned database and temporary directory is attempted even when one fails or throws, and the error names only the exact failed databases and directories, with no pattern, no hand-cleanup hint and no underlying error text.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

## Running

Default, database-free:

```text
cd packages/database
../../node_modules/.bin/jest --runInBand --coverage=false __tests__/migrationSequencing
```

Real candidates (extract exact commits outside the worktree; each into its own new directory):

```text
mkdir -p /tmp/migseq-archives/<key>
git archive <commit> packages/database/drizzle | tar -x -C /tmp/migseq-archives/<key>
MIGRATION_SEQUENCING_ARCHIVES=/tmp/migseq-archives \
  ../../node_modules/.bin/jest --runInBand --coverage=false __tests__/migrationSequencing
```

Keys are `assignment`, `customer`, `variant`, `invoices`, `whatsapp`, `main` (7450519) and `mergedMain` (94810b1b). Add
`MIGRATION_SEQUENCING_UPDATE_MANIFEST=1` only to rewrite `candidates.json` and `mergedChain.json` from the archives, then
review the diff.

Check a folder you intend to merge, for example the merged result of the next candidate:

```text
MIGRATION_SEQUENCING_FOLDER=<path to a drizzle folder> \
  ../../node_modules/.bin/jest --runInBand --coverage=false __tests__/migrationSequencing/repoMigrationFolder
```

Real Postgres (yours, loopback, disposable; never a shared database):

```text
cd apps/api
pnpm test:db -- __tests__/db/migrationSequencingParity
```

## Updating the merged chain

The ceiling lives in `__tests__/fixtures/migrationSequencing/mergedChain.json`. The repo-folder test fails if
anything above 0022 is not in that record, in order, with its exact entries and SQL. When a further migration
merges, the owner regenerates the record from an archive of that main commit (the `UPDATE_MANIFEST` run above) and
says so in the pull request; the harness will not infer it.

## Decisions for the central integration owner

- `repoMigrationFolder.test.ts` runs in the default suite and fails on any migration not in `mergedChain.json`. So
  every future migration pull request (including the variant migration being prepared) fails it until the owner
  updates that record. That is intended as a guard, but it is the owner's call whether to keep it default or make it
  opt-in.
- Tests that a future merge above 24 (for example the variant migration) is expected to break, deliberately, until
  the owner updates the records:
  - `repoMigrationFolder.test.ts`: the "nothing above 0022 except the merged chain" check, the "no unmerged
    candidate" check (the merged SQL would match a candidate's hash) and the name-collision check (the candidate's
    names would now exist).
  - `actualChain.test.ts`: the "unmerged candidates" checks, which list the unmerged keys and the keys skipped at the
    head as fixed values. The skip check also simulates against the real journal but expects against the recorded
    head `when`, so its expectation flips once a newer head lands.
  - `realMergedChain.test.ts`: the list of merged sources in the file must gain the new migration before the
    record is regenerated.
- The Postgres parity suite and `actualChain.test.ts` fail, not skip, when the real folder lacks the recorded chain,
  so a missing 0024 can no longer pass quietly.
- The Postgres parity suite always upgrades from the legacy cutoffs 22 and 23 to the real head, so a later merge does
  not skip it. The owner decides whether to add a new cutoff for each later migration.

## Known gaps

- The Postgres parity suite was written but **not executed**. The authoring environment had no Postgres binaries, no
  `TEST_DATABASE_URL`, and the only running database ports (54321 to 54327) are ssh tunnels, a shared process that
  was not used. Colima is installed but was not started. It was typechecked and linted only.
- Typecheck: the package's own `tsc --noEmit` fails in this worktree because `@types/node` and workspace modules do
  not resolve through the shared `node_modules` link (an environment fault that also affects existing tests). The new
  files were typechecked with a temporary tsconfig outside the repo that used `skipLibCheck` and path mapping, and
  were clean; the Postgres suite was typechecked the same way. `eslint` on the new files passed.
- `harnessSetting` reads environment variables through a parameter, the same pattern as `getTestDatabaseUrl`, so the
  turbo undeclared-env rule does not see them. A turbo cache hit could therefore ignore a change in those variables.
  They are intended for manual runs, not CI caching, and `turbo.json` was deliberately not edited.
- Recovery and invitations have no staged migration to read, so they are not compared.
- Name extraction reads SQL text. It does not know argument lists for functions, and it does not parse constraints
  inside dynamic SQL.
- The `when` rule is modelled from `drizzle-orm@0.45.4` source and, in the Postgres suite, checked against the real
  migrator. `drizzle-kit migrate` (the `db:migrate` script) was not separately exercised.
- Snapshots are compared by id and parent only. Whether a regenerated snapshot matches the merged schema needs
  `drizzle-kit generate`, which was not run.
