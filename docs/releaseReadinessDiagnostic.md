# Release-readiness diagnostic (P0-25, synthetic deployments)

A local, offline, fail-closed checklist: [`scripts/releaseReadiness.mjs`](../scripts/releaseReadiness.mjs), tested by
[`scripts/__tests__/releaseReadiness.test.mjs`](../scripts/__tests__/releaseReadiness.test.mjs). It is picked up by the existing
`pnpm test:scripts` glob; no package, CI, workflow, env or runtime file was changed.

## What is new, and what already existed

| Already existed                                                                                            | Gap this fills                                                                                                    |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `parseEnv` in `apps/api/src/env` validates config, but only at server start, and throws on the first error | A checklist you can run without booting the API, listing every problem by name, with the gate states in one place |
| `.env.example` documents each gate and its pre-live blockers                                               | A check that the template still leaves every gate off and that those blocker notes have not silently changed      |
| Rollback and restart evidence lives in docs and DB tests (see Evidence files below)                        | One place that confirms the evidence files exist at one exact commit/tree, and how a gate is rolled back          |
| `docs/releasing.md` covers EAS builds and OTA rollback                                                     | Unchanged. This diagnostic does not cover builds, stores or OTA                                                   |

Nothing here duplicates `parseEnv`: the script does not re-run its schema. It mirrors only the presence, pairing and gate
rules, and two checks fail closed if the API env source changes underneath it: every `ENV_SCHEMA` key must be explicitly
classified, the env constants must equal a reviewed SHA-256 pin, and the flag and default rules must still hold (see
"Drift detection").

## Run it

Use a file of synthetic values kept outside the repository, or the process environment:

```sh
node scripts/releaseReadiness.mjs --env-file /path/to/synthetic.env
node scripts/releaseReadiness.mjs --process-env
node scripts/releaseReadiness.mjs --env-file /path/to/synthetic.env --json
```

Exit codes: `0` checklist passed, `1` blocked, `2` usage or read error. There is no default source: with neither
`--env-file` nor `--process-env` it refuses with exit 2 rather than assume an empty or current environment.
`--process-env` reads only the classified names, `APP_ENV`/`NODE_ENV`, and the key names found in the API `ENV_SCHEMA`; it
never enumerates the environment.

Non-loopback URL hosts are reported `UNVERIFIED` (blocking) unless you pass `--declare-synthetic-deployment`. That flag is
an operator attestation; the script cannot verify it and says so in its output.

## Claims and non-claims

The report opens with these statements, and the tests assert them:

- Offline. No network, database, Redis, provider, cloud or deployment access. Nothing is written or changed.
- It does not certify production readiness or provider readiness, and it does not enable any gate.
- A pass means only: this config names no provider, every rollout gate is off, and the repository evidence is present at
  the printed commit and tree.

It never prints a config value. Output holds names, counts, line numbers and verdicts. URL parse errors are swallowed, a bad
env-file path is not echoed, and the env-file name is shown by basename only. Tests plant a sentinel secret in every
provider name, in the required names and in an unrelated process variable, and assert it never appears in stdout,
stderr or JSON.

## Checks

Statuses: `PASS`; `FAIL` and `UNVERIFIED` both block (exit 1); `OPEN` is a known unresolved item that is listed but does
not block, because the gates it guards are required to be off.

Repository side (against the repository root, or `--repo-root`). Every path is judged against the commit object named in
the output, never by whether a file merely exists on disk:

1. **Commit/tree.** Prints the exact `HEAD` commit and tree. Fails if any tracked file differs from `HEAD`; `UNVERIFIED`
   if git or a repository root is unavailable, or if the repository configures a filter driver (see "Git safety").
   Untracked files are counted and reported, not treated as part of the commit.
2. **Read files are tracked and identical.** Each file whose text this run reads (`REPO_READ_FILES`: the env schema, the
   template, the API constants and entry point, `turbo.json`, the releasing guide and the receipt doc) must be tracked in
   that commit and its bytes must equal the commit's blob. An untracked same-name file, a modified, deleted or
   assume-unchanged file all fail. Content is compared with `git hash-object --no-filters`, so the stat cache cannot hide it.
3. **Env constants match the reviewed pin.** The key scan is a text scan, so it cannot see a quoted key, a spread, a
   computed key or a re-indented key while still matching every other key. Instead of trusting it, the script pins the
   SHA-256 of the whole `apps/api/src/env/constants.ts` (CRLF normalised) as `ENV_CONSTANTS_REVIEWED_SHA256`. Any byte
   change, even a comment, makes this check `UNVERIFIED` until a person re-reviews the classification and updates the
   pin. Against latest main the pin matches.
4. **Every schema key is classified.** Each key in `ENV_SCHEMA` must be listed in `ENV_CLASSIFICATION` as exactly one of
   `required`, `optionalNonProvider`, `gate` or `providerAdjacent`. An unclassified key, a classified key that left the
   schema, or a schema that yields no keys is `UNVERIFIED`. A fully classified result is reported `UNVERIFIED` too when
   the pin does not match, because the extraction then cannot be trusted. Against latest main: 49 keys extracted, 49
   classified (required 4, optional 19, gate 6, provider-adjacent 20). `META_GRAPH_API_VERSION` and `STORAGE_REGION` are
   provider-adjacent, so setting either fails the no-provider check.
5. **Schema drift.** Fails if a boolean flag appears that is neither a gate nor a known non-gate flag, a classified flag
   disappears, `ENV_FLAG` stops defaulting to `false`, or the OAuth provider list changes.
6. **Env template.** `apps/api/.env.example` must document all six gates and none may be active and not `false`.
7. **Evidence files.** The ten rollback/readiness docs and tests in `EVIDENCE_FILES` must be tracked in the printed commit
   (an untracked same-name file fails). Existence in the commit only: their tests are **not** run here (the database ones
   need a disposable `TEST_DATABASE_URL`, see [`apiClientReleaseRegression.md`](order-management/apiClientReleaseRegression.md)).
8. **Rollback model.** `apps/api/src/index.ts` parses the env once at start, so rolling back any gate means setting it to
   `false` and restarting the process. The OTA rollback text in `docs/releasing.md` is still present. Store binary
   releases cannot be rolled back by OTA (that guide says so).
9. **Open items** (each needs its documented marker text to remain, else `UNVERIFIED` for a fresh review):
   sender pre-live gates listed as unsigned-off, order retention and erasure, manual-order receipt recovery, stock-adjust
   reconciliation, and Meta provider unverified.
10. **Send admission-budget enforcement evidence.** A source-text search, not a runtime check. It runs `git grep` of the
    printed commit for `INBOX_SEND_LIMIT_PER_` outside the env module, so an untracked working-tree file neither hides nor
    creates a reader. No reader: `OPEN` (the limits are parsed but unused). A reader present: `UNVERIFIED`, because code
    referencing the limits exists but this script runs no Redis, database or test and so cannot show that the budget is
    enforced. It never reports the budget as enforced or as not enforced.

Config side (the chosen env source):

1. Source well formed: no malformed lines, no repeated known names (a later `=true` cannot hide behind an earlier `=false`).
2. Required names present and plausible: `DATABASE_URL` (postgres, not the template placeholder), `REDIS_URL`
   (redis/rediss), `BETTER_AUTH_SECRET` (at least 32 characters), `BETTER_AUTH_URL` (http(s) origin).
3. Every rollout gate is unset (default off) or `false`. `true`, even padded with spaces, fails; so does any other value,
   because startup would reject it.
4. Paired names are all-or-nothing, as at startup: secret box key and id, Instagram pair, storage trio, OAuth pairs,
   Maileroo pair, and the conflicting web URL aliases. The secret-box and storage groups are read from the API source.
5. No provider or provider-adjacent name is set (the 20 `providerAdjacent` names: Meta, Instagram, OAuth, mail, storage,
   secret-box keys). Fail-closed: a set name fails even if its value is fake, because the script cannot tell fake from real.
6. No unclassified schema key is set: a key the script cannot classify but the config sets is `UNVERIFIED`, by name only.
7. No production claim: `APP_ENV` or `NODE_ENV` equal to `production` fails even with the attestation flag. Hosts are
   classified loopback or not, and only the variable name is printed.

## Git safety

Every git call runs with an allowlisted environment and fixed arguments, so the caller's environment and a repository's own
configuration cannot make this script execute anything:

- Environment: only `PATH`, plus `GIT_OPTIONAL_LOCKS=0`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and
  `GIT_CONFIG_SYSTEM=/dev/null`. `PATH` is read by name (`process.env.PATH`); the process environment is never enumerated
  or copied, and a test watches `process.env` to prove no enumeration. Nothing else is inherited, so `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`,
  `GIT_CONFIG_COUNT`/`KEY`/`VALUE`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS` and credentials never reach git.
- Arguments: `--no-optional-locks --literal-pathspecs -c core.fsmonitor=false -c core.hooksPath=/dev/null`.
- Filter drivers: `git status` can run a configured `filter.*.clean` command on stat-dirty files. Before status the script
  asks git whether any `filter.*` key exists. If one does, status is skipped and the commit check is `UNVERIFIED`; the
  filter is never run. File content is still compared with `hash-object --no-filters` and read from the object database
  with `ls-tree`/`grep`, which do not run filters either. A repository that legitimately uses a local filter (for
  example Git LFS configured locally) is therefore reported `UNVERIFIED`, which is the intended fail-closed result.
- Tests prove this with real fixture repositories and marker files: an inherited `GIT_CONFIG_*` fsmonitor override, a local
  `core.fsmonitor`, and a local `filter.probe.clean` each write a marker only if they run, and the marker stays absent. A
  control run of unsanitized `git status` in the same fixtures does run them, so the tests can fail.

## Evidence files and what they prove

The script lists, but does not execute: `apiClientReleaseRegression`, `apiClientRollbackAcceptance`,
`apiClientRestartAcceptance`, `receiptHealth` and `webhookCrashRecovery` database tests, the env parser test, and four docs.
They are checked as tracked in the printed commit, not merely present on disk.
Their own docs state their limits (for example the release regression notes that conversation assignment routes are not
mounted in `apps/api/src/index.ts`). Run them separately, with the loopback disposable database described there.

## Exact limits

- **Not run:** the database tests above, typecheck, lint of other packages, and the API itself. It does not start the
  server, so it cannot prove the API accepts the config; use `parseEnv` (startup) for that.
- **Mirrors, not imports.** The script cannot import the TypeScript env module without a build step, so it mirrors the
  rules and guards drift by reading the source text. A rule change that keeps the same shapes (for example a new
  required-when-enabled name) will not be noticed while its gate is off, which is the only state this script passes.
- **Text extraction is not a parser, so it is pinned.** `ENV_SCHEMA` keys are read as two-space-indented `NAME:` lines
  between `export const ENV_SCHEMA = z.object({` and the closing `});`. Rather than claim that is complete, the whole
  constants file is pinned by SHA-256 (see check 3); a hidden key can only go unnoticed if the pin is updated without a
  real review. Tests add a quoted key, a spread, a computed key, a four-space key and a tab-indented key beside the
  existing keys: the scan still recognises every existing key and misses the new one, and the pin turns the run
  `UNVERIFIED`. The pin is over this one file; `apps/api/src/constants.ts` (OAuth provider list) is covered only by the
  `sourceDrift` check.
- **Latest main (`c0592c59`) already contains #192, #193 and #194.** `apps/api/src/index.ts` there wires
  `createAdmissionBudget` with `env.INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE` and `..._PER_WORKSPACE_PER_MINUTE`, and
  `.env.example` now says to set explicit positive budgets and "verify enforcement and recovery with real Redis/PG tests
  before enabling the sender. No limits are supplied by default." This diagnostic therefore reports the admission item
  `UNVERIFIED` (code present, runtime enforcement unverified), which blocks the verdict on latest main until a person
  reviews it. That is deliberate: this offline script cannot establish enforcement, and the Redis/PostgreSQL tests it
  points at are not run here. It also says nothing about #192 outbox revalidation or #194 receipt observability beyond
  the documented pre-live markers still being present in the env template.
- **Turbo finding, unchanged.** `turbo.json` `globalEnv` lacks `INBOX_OUTBOUND_SENDER_ENABLED` and
  `ORDERS_MANUAL_CREATE_ENABLED`. Reported as `OPEN`. Whether it changes anything for `turbo run` tasks was not verified,
  and the file was left as it is (shared config outside this change).
- **Synthetic attestation is not verification.** A remote database or Redis host passes only with the flag, and only as
  operator-attested.
- **Real readiness is separate owner authorization.** No credentials, provider, customer data, spend, deployment or gate
  activation is used or implied. Provider readiness, Meta app review and business verification remain unverified.

## Drift detection and maintenance

Any change to `apps/api/src/env/constants.ts` makes `envSourcePin` and `schemaClassification` `UNVERIFIED`. To clear it:
review the diff for new, removed, renamed, quoted, spread or re-indented keys, update `ENV_CLASSIFICATION` with an explicit
class for each, then set `ENV_CONSTANTS_REVIEWED_SHA256` to the new hash (`hashEnvConstants` in the script computes it).
The lists `ROLLOUT_GATES`, `BASE_REQUIRED_NAMES` and `PROVIDER_NAMES` are derived from that one map. Add a boolean flag, or
an OAuth provider, and `sourceDrift` fails until the script is updated. These failures are intended.

## CI coupling

`pnpm test:scripts` (`.github/workflows/ci.yml`) runs the new test file. The fixture tests write their own synthetic
repository, so they do not read real repository text. The one real-repository test asserts only stable invariants
(template gates off, evidence files tracked, rollback model) and tolerates `OPEN` or `UNVERIFIED` for the open items, and
any drift, pin or classification status, so another owner changing env keys, `.env.example` markers or admission code does
not turn CI red. The fixture tests use their own pin. The
runtime script still fails closed on that drift; that is the intended signal, read by whoever runs the checklist.

## Verification record

Rebased onto latest main `c0592c598a839a1868f11fbf4d6fc53bcb6021b2` (which includes #191 to #197). `apps/api/src/env/constants.ts`
is byte-identical to the previous base `d5704fe9` (blob `0b27997508af45841038897b8f23196aba92def8`), so the reviewed pin
carries over. The diagnostic adds only its three files on top of main. Installed tools: Node `v22.22.0`, git `2.54.0`,
pnpm `10.11.1`. The repository requires Node 24 for its pnpm scripts, so `pnpm test:scripts` refused to run here
(`ERR_PNPM_UNSUPPORTED_ENGINE`) and the underlying `node --test` commands were run directly. Node 24 was not used.

- `node --test scripts/__tests__/releaseReadiness.test.mjs`: 40 tests, 40 pass, 0 fail.
- `node --test 'scripts/**/*.test.mjs'`: 51 tests, 50 pass, 1 fail. The failure is `routingDependencies.test.mjs`
  (`Cannot find module 'expo-router/package.json'`), pre-existing and environmental: this worktree has only the root
  `node_modules` linked and no `apps/expo/node_modules`. It does not touch the new files.
- `pnpm exec eslint` and `pnpm exec prettier --check` on the script, the test and this doc: clean.
- Mutation checks on the script, each reverted and confirmed identical to the original, each made at least one test fail:
  the git-safety mutations (dropping the `core.fsmonitor=false` override, inheriting `process.env` into git, skipping
  filter-driver detection, counting an untracked evidence file as present, comparing content by stat instead of hash,
  ignoring unclassified keys) and the pin mutations (pin always matching, classification trusting an unreviewed source,
  enumerating `process.env` for the git environment, restoring the old admission title, no CRLF normalisation).
- Real run on latest main with a synthetic loopback env file: pin matches, 49 of 49 real schema keys classified, and the
  admission item is `UNVERIFIED` as described above; see the review hand-off for the exact commit, tree and output.
- Not run: API startup, database and Redis tests, the rest of the repository's test suites, any provider, network or
  deployment step.
