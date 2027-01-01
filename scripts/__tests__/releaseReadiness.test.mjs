import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ENV_CLASS,
  ENV_CLASSIFICATION,
  ENV_CONSTANTS_REVIEWED_SHA256,
  ENV_CONSTANTS_PATH,
  ENV_EXAMPLE_PATH,
  EVIDENCE_FILES,
  KNOWN_NAMES,
  NON_GATE_FLAGS,
  OPEN_ITEMS,
  PROVIDER_NAMES,
  REPO_FILES,
  REPO_READ_FILES,
  ROLLOUT_GATES,
  STATUS,
  collectGitEvidence,
  formatReport,
  hashEnvConstants,
  main,
  parseArgs,
  parseEnvText,
  readEnvSourceFacts,
  readProcessEnvNames,
  runConfigChecks,
  runReleaseReadiness,
  runRepoChecks,
} from '../releaseReadiness.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const scriptPath = path.join(repositoryRoot, 'scripts/releaseReadiness.mjs');
const CLEAN_GIT = {
  available: true,
  commit: 'a'.repeat(40),
  tree: 'b'.repeat(40),
  trackedChanges: 0,
  untracked: 0,
  statusSkipped: null,
  fileStates: Object.fromEntries(REPO_FILES.map((file) => [file, 'match'])),
};
const SECRET = 'SENTINEL_VALUE_must_never_be_printed_0123456789';

/** Returns an environment holding only the search path, so children inherit nothing else. */
function pathOnlyEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => name === 'PATH'));
}

/** Builds a valid synthetic env map, with overrides. */
function validEnv(overrides = {}) {
  return {
    DATABASE_URL: `postgres://synth:${SECRET}@127.0.0.1:5432/synth`,
    REDIS_URL: 'redis://localhost:6379',
    BETTER_AUTH_SECRET: `${SECRET}${SECRET}`,
    BETTER_AUTH_URL: 'http://localhost:3001',
    ...overrides,
  };
}

/** Renders an env map as dotenv text. */
function toEnvText(values) {
  return `${Object.entries(values)
    .map(([name, value]) => `${name}=${value}`)
    .join('\n')}\n`;
}

/** Wraps an env map in the parsed-source shape. */
function sourceOf(values) {
  return { values, duplicates: [], malformedLines: [] };
}

/** Finds one check by id. */
function byId(checks, id) {
  const check = checks.find((item) => item.id === id);
  assert.ok(check, `check ${id} exists`);
  return check;
}

/** Reports whether a path exists on disk. */
async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** Builds self-contained fixture file contents so these tests do not depend on the real repository's text. */
function buildFixtureContents() {
  const flagNames = new Set([...ROLLOUT_GATES, ...NON_GATE_FLAGS]);
  const schemaLines = Object.keys(ENV_CLASSIFICATION).map((name) =>
    flagNames.has(name) ? `  ${name}: ENV_FLAG,` : `  ${name}: z.string().optional(),`
  );
  const markerLines = (file) =>
    OPEN_ITEMS.filter((item) => item.file === file).map((item) => `# ${item.marker}`);
  const contents = new Map([
    [
      ENV_CONSTANTS_PATH,
      [
        'const ENV_FLAG = z',
        "  .enum(['true', 'false'])",
        "  .default('false')",
        '  .transform((value) => value === "true");',
        'export const INBOX_REQUIRED_TOGETHER = [',
        "  ['INBOX_SECRETS_ENCRYPTION_KEY', 'INBOX_SECRETS_KEY_ID'],",
        "  ['INSTAGRAM_APP_ID', 'INSTAGRAM_APP_SECRET'],",
        "  ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'],",
        '] as const;',
        'export const ENV_SCHEMA = z.object({',
        ...schemaLines,
        '});',
        '',
      ].join('\n'),
    ],
    [
      ENV_EXAMPLE_PATH,
      [
        'DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DATABASE',
        ...ROLLOUT_GATES.map((gate) => `# ${gate}=false`),
        ...markerLines(ENV_EXAMPLE_PATH),
        '',
      ].join('\n'),
    ],
    [
      'apps/api/src/constants.ts',
      "export const OAUTH_PROVIDER_IDS = ['google', 'facebook'] as const;\n",
    ],
    ['apps/api/src/index.ts', 'const env = parseEnv(process.env);\n'],
    ['turbo.json', JSON.stringify({ globalEnv: [...flagNames] }, null, 2)],
    ['docs/releasing.md', 'For a bad OTA, republish the last known-good update.\n'],
    ['.gitattributes', '* -text\n'],
  ]);
  for (const file of EVIDENCE_FILES) {
    if (!contents.has(file)) contents.set(file, `${markerLines(file).join('\n')}\n`);
  }
  return contents;
}

/** Pin of the unmodified fixture env constants, standing in for the reviewed pin in fixture repositories. */
const FIXTURE_PIN = hashEnvConstants(buildFixtureContents().get(ENV_CONSTANTS_PATH));

/** Runs the repository checks on a fixture with the fixture pin, collecting real git evidence by default. */
function checksFor(root, gitEvidence, options = {}) {
  return runRepoChecks(root, gitEvidence ?? collectGitEvidence(root), {
    envConstantsSha256: FIXTURE_PIN,
    ...options,
  });
}

/** Runs the command line in-process with the fixture pin so a fully passing fixture can exit 0. */
function runMain(args, processEnv = {}) {
  let stdout = '';
  let stderr = '';
  const status = main(args, {
    stdout: (text) => (stdout += text),
    stderr: (text) => (stderr += text),
    processEnv,
    envConstantsSha256: FIXTURE_PIN,
  });
  return { status, stdout, stderr };
}

/** Runs a function with some process environment variables temporarily set, then restores them. */
async function withProcessEnv(overrides, run) {
  const saved = Object.fromEntries(Object.keys(overrides).map((name) => [name, process.env[name]]));
  Object.assign(process.env, overrides);
  try {
    return await run();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

/** Runs git in a fixture with no inherited configuration, for building and inspecting fixtures. */
function fixtureGit(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...pathOnlyEnv(),
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
}

/** Writes the fixture repository, runs optional edits, then commits it so checks judge a real commit. */
async function makeFixtureRepo(context, { edit, afterCommit, omit = [], git = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'release-readiness-'));
  context.after(() => rm(root, { force: true, recursive: true }));
  for (const [file, text] of buildFixtureContents()) {
    if (omit.includes(file)) continue;
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  }
  if (edit) await edit(root);
  if (git) {
    fixtureGit(root, 'init', '-q');
    fixtureGit(root, 'add', '-A');
    fixtureGit(
      root,
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'user.name=test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      'fixture'
    );
  }
  if (afterCommit) await afterCommit(root);
  return root;
}

/** Edits one fixture file in place. */
async function editFixtureFile(root, file, edit) {
  const target = path.join(root, file);
  await writeFile(target, edit(await readFile(target, 'utf8')));
}

/** Writes an executable shell script that records it ran by creating a marker file. */
async function writeMarkerScript(directory, name, marker, extraLines = '') {
  const script = path.join(directory, name);
  await writeFile(script, `#!/bin/sh\ntouch "${marker}"\n${extraLines}`);
  await chmod(script, 0o755);
  return script;
}

/** Runs the real CLI in a child process with a scrubbed environment. */
function runCli(args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    encoding: 'utf8',
    env: { ...pathOnlyEnv(), ...env },
  });
}

test('parses dotenv text without echoing values and reports duplicates and malformed lines', () => {
  const parsed = parseEnvText(
    [
      '# comment',
      '',
      'A=1',
      'export B="two words"',
      "C='x'",
      'D=plain # trailing',
      'A=2',
      'not a pair',
    ].join('\n')
  );
  assert.deepEqual(parsed.values, { A: '2', B: 'two words', C: 'x', D: 'plain' });
  assert.deepEqual(parsed.duplicates, ['A']);
  assert.deepEqual(parsed.malformedLines, [8]);
});

test('reads only known and schema names from the process environment', () => {
  const { values } = readProcessEnvNames({
    DATABASE_URL: 'x',
    UNRELATED_SECRET: SECRET,
    EXTRA_SCHEMA_KEY: 'y',
  });
  assert.deepEqual(values, { DATABASE_URL: 'x' });
  const withExtra = readProcessEnvNames({ EXTRA_SCHEMA_KEY: 'y', UNRELATED_SECRET: SECRET }, [
    'EXTRA_SCHEMA_KEY',
  ]);
  assert.deepEqual(withExtra.values, { EXTRA_SCHEMA_KEY: 'y' });
  assert.ok(!KNOWN_NAMES.includes('UNRELATED_SECRET'));
});

test('the classification map gives every key exactly one valid class, including the reviewed omissions', () => {
  const classes = Object.values(ENV_CLASS);
  for (const [name, envClass] of Object.entries(ENV_CLASSIFICATION)) {
    assert.ok(classes.includes(envClass), `${name} has a valid class`);
  }
  const reviewedOmissions = [
    'APP_SCHEME',
    'REDIS_RATE_LIMIT_PREFIX',
    'AUTH_TRUSTED_PROXY_IP_HEADER',
    'API_PORT',
    'META_GRAPH_API_VERSION',
    'INBOX_WINDOW_SAFETY_MARGIN_SECONDS',
    'INBOX_WINDOW_CLOSING_SOON_SECONDS',
    'INBOX_OUTBOX_STALE_AFTER_SECONDS',
    'INBOX_WEBHOOK_MAX_BYTES',
    'INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE',
    'INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE',
    'STORAGE_REGION',
    'INBOX_ATTACHMENT_LIMITS',
    'INBOX_SIGNED_URL_TTL_SECONDS',
    'INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS',
  ];
  for (const name of reviewedOmissions) assert.ok(Object.hasOwn(ENV_CLASSIFICATION, name), name);
  assert.equal(ENV_CLASSIFICATION.META_GRAPH_API_VERSION, ENV_CLASS.PROVIDER);
  assert.equal(ENV_CLASSIFICATION.STORAGE_REGION, ENV_CLASS.PROVIDER);
  assert.equal(ENV_CLASSIFICATION.API_PORT, ENV_CLASS.OPTIONAL);
  assert.deepEqual(
    ROLLOUT_GATES,
    Object.keys(ENV_CLASSIFICATION).filter((name) => ENV_CLASSIFICATION[name] === ENV_CLASS.GATE)
  );
  assert.ok(PROVIDER_NAMES.includes('META_GRAPH_API_VERSION'));
  assert.ok(KNOWN_NAMES.includes('APP_ENV') && KNOWN_NAMES.includes('NODE_ENV'));
});

test('the fixture schema built from the classification map classifies cleanly', async (context) => {
  const root = await makeFixtureRepo(context);
  const check = byId(checksFor(root), 'schemaClassification');
  assert.equal(check.status, STATUS.PASS, check.detail);
  const count = Object.keys(ENV_CLASSIFICATION).length;
  assert.match(check.detail, new RegExp(`${count} schema keys extracted, ${count} classified`));
});

test('an unknown, removed or unextractable schema key fails closed as UNVERIFIED by name only', async (context) => {
  const unknown = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_CONSTANTS_PATH, (text) =>
        text.replace(/\n\}\);\n$/, '\n  FOO_SECRET: z.string().min(1),\n});\n')
      ),
  });
  const unknownCheck = byId(checksFor(unknown), 'schemaClassification');
  assert.equal(unknownCheck.status, STATUS.UNVERIFIED);
  assert.match(unknownCheck.detail, /schema keys with no classification: FOO_SECRET/);

  const removed = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_CONSTANTS_PATH, (text) =>
        text.replace('  REDIS_URL:', '  REDIS_LOCATION:')
      ),
  });
  const removedCheck = byId(checksFor(removed), 'schemaClassification');
  assert.equal(removedCheck.status, STATUS.UNVERIFIED);
  assert.match(removedCheck.detail, /no classification: REDIS_LOCATION/);
  assert.match(removedCheck.detail, /no longer in the schema: REDIS_URL/);

  const empty = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_CONSTANTS_PATH, (text) =>
        text.replace('export const ENV_SCHEMA', 'const OTHER')
      ),
  });
  assert.equal(byId(checksFor(empty), 'schemaClassification').status, STATUS.UNVERIFIED);

  const unreadable = await makeFixtureRepo(context, { omit: [ENV_CONSTANTS_PATH] });
  assert.equal(byId(checksFor(unreadable), 'schemaClassification').status, STATUS.UNVERIFIED);
  assert.equal(byId(checksFor(unreadable), 'sourceDrift').status, STATUS.UNVERIFIED);
});

test('an unknown schema key that is set in the config is UNVERIFIED and its value is never printed', async (context) => {
  const root = await makeFixtureRepo(context, {
    edit: (fixtureRoot) =>
      editFixtureFile(fixtureRoot, ENV_CONSTANTS_PATH, (text) =>
        text.replace(/\n\}\);\n$/, '\n  FOO_SECRET: z.string().min(1),\n});\n')
      ),
  });
  const checks = runConfigChecks(sourceOf(validEnv({ FOO_SECRET: SECRET })), { repoRoot: root });
  const check = byId(checks, 'unclassifiedConfig');
  assert.equal(check.status, STATUS.UNVERIFIED);
  assert.match(check.detail, /FOO_SECRET/);
  assert.ok(!JSON.stringify(checks).includes(SECRET));

  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv({ FOO_SECRET: SECRET })));
  const fromFile = runCli(['--env-file', envFile, '--repo-root', root]);
  assert.equal(fromFile.status, 1);
  assert.match(fromFile.stdout, /FOO_SECRET/);
  assert.ok(!fromFile.stdout.includes(SECRET) && !fromFile.stderr.includes(SECRET));

  const fromProcess = runCli(['--process-env', '--repo-root', root], {
    ...validEnv(),
    FOO_SECRET: SECRET,
    UNRELATED_TOKEN: SECRET,
  });
  assert.equal(fromProcess.status, 1);
  assert.match(fromProcess.stdout, /\[UNVERIFIED\] No unclassified schema key is set/);
  assert.ok(
    !fromProcess.stdout.includes(SECRET) && !fromProcess.stdout.includes('UNRELATED_TOKEN')
  );
});

test('the reviewed pin is a SHA-256 and ignores CRLF line endings', () => {
  assert.match(ENV_CONSTANTS_REVIEWED_SHA256, /^[0-9a-f]{64}$/);
  const text = buildFixtureContents().get(ENV_CONSTANTS_PATH);
  assert.equal(hashEnvConstants(text), hashEnvConstants(text.replaceAll('\n', '\r\n')));
  assert.notEqual(hashEnvConstants(text), hashEnvConstants(`${text} `));
});

test('the unmodified fixture constants match the pin and classify cleanly', async (context) => {
  const root = await makeFixtureRepo(context);
  const checks = checksFor(root);
  assert.equal(byId(checks, 'envSourcePin').status, STATUS.PASS);
  assert.equal(byId(checks, 'schemaClassification').status, STATUS.PASS);
});

test('a quoted key, spread, re-indented key or tab-indented key that the text scan misses is caught by the pin', async (context) => {
  const hidden = [
    ["  'QUOTED_SECRET': z.string().min(1),", 'QUOTED_SECRET'],
    ['  ...extraSchemaKeys,', 'extraSchemaKeys'],
    ['    DEEP_SECRET: z.string().min(1),', 'DEEP_SECRET'],
    ['\tTAB_SECRET: z.string().min(1),', 'TAB_SECRET'],
    ['  ["COMPUTED_SECRET"]: z.string().min(1),', 'COMPUTED_SECRET'],
  ];
  const classified = Object.keys(ENV_CLASSIFICATION).sort();
  for (const [line, hiddenName] of hidden) {
    const root = await makeFixtureRepo(context, {
      edit: (fixtureRoot) =>
        editFixtureFile(fixtureRoot, ENV_CONSTANTS_PATH, (text) =>
          text.replace(/\n\}\);\n$/, `\n${line}\n});\n`)
        ),
    });
    const facts = readEnvSourceFacts(root);
    assert.deepEqual(
      [...facts.schemaNames].sort(),
      classified,
      `${hiddenName}: the text scan still sees every classified key and silently misses the new one`
    );
    const checks = checksFor(root);
    assert.equal(byId(checks, 'envSourcePin').status, STATUS.UNVERIFIED, hiddenName);
    assert.match(byId(checks, 'envSourcePin').detail, /differs from the reviewed pin/);
    const classification = byId(checks, 'schemaClassification');
    assert.equal(classification.status, STATUS.UNVERIFIED, hiddenName);
    assert.match(classification.detail, /cannot be trusted/);
    assert.ok(!JSON.stringify(checks).includes(SECRET));
  }
});

test('any byte change to the env constants, even a comment, invalidates the pin', async (context) => {
  const root = await makeFixtureRepo(context, {
    edit: (fixtureRoot) =>
      editFixtureFile(fixtureRoot, ENV_CONSTANTS_PATH, (text) => `// harmless comment\n${text}`),
  });
  assert.equal(byId(checksFor(root), 'envSourcePin').status, STATUS.UNVERIFIED);
  const reviewed = hashEnvConstants(await readFile(path.join(root, ENV_CONSTANTS_PATH), 'utf8'));
  assert.equal(
    byId(checksFor(root, undefined, { envConstantsSha256: reviewed }), 'envSourcePin').status,
    STATUS.PASS,
    'updating the pin after review restores PASS'
  );
  const unreadable = await makeFixtureRepo(context, { omit: [ENV_CONSTANTS_PATH] });
  assert.equal(byId(checksFor(unreadable), 'envSourcePin').status, STATUS.UNVERIFIED);
});

test('repository checks read the real repository without unreadable files', () => {
  const checks = runRepoChecks(repositoryRoot, CLEAN_GIT);
  // Stable invariants only. Drift, classification and open-item statuses are left to the runtime check,
  // so another owner's change to env keys, markers or admission code cannot turn this suite red.
  for (const id of [
    'commit',
    'sourceFilesTracked',
    'envExampleGates',
    'evidenceFiles',
    'rollbackModel',
  ]) {
    assert.equal(byId(checks, id).status, STATUS.PASS, `${id}: ${byId(checks, id).detail}`);
  }
  for (const item of OPEN_ITEMS) {
    assert.ok([STATUS.OPEN, STATUS.UNVERIFIED].includes(byId(checks, `open:${item.id}`).status));
  }
  assert.ok(byId(checks, 'sourceDrift'));
  assert.ok(byId(checks, 'schemaClassification'));
  assert.ok(byId(checks, 'open:admissionBudgets'));
  const facts = readEnvSourceFacts(repositoryRoot);
  assert.ok(facts.schemaNames.length > 0, 'the real ENV_SCHEMA keys can be extracted');
});

test('a dirty tracked tree, missing git or a skipped status makes the evidence check fail closed', () => {
  const dirty = runRepoChecks(repositoryRoot, { ...CLEAN_GIT, trackedChanges: 2 });
  assert.equal(byId(dirty, 'commit').status, STATUS.FAIL);
  const missing = runRepoChecks(repositoryRoot, { available: false, reason: 'git unavailable' });
  assert.equal(byId(missing, 'commit').status, STATUS.UNVERIFIED);
  assert.equal(byId(missing, 'evidenceFiles').status, STATUS.UNVERIFIED);
  assert.equal(byId(missing, 'sourceFilesTracked').status, STATUS.UNVERIFIED);
  assert.equal(byId(missing, 'open:admissionBudgets').status, STATUS.UNVERIFIED);
  const skipped = runRepoChecks(repositoryRoot, {
    ...CLEAN_GIT,
    trackedChanges: null,
    statusSkipped: 'repository config defines filter drivers',
  });
  assert.equal(byId(skipped, 'commit').status, STATUS.UNVERIFIED);
});

test('fails closed when the env template turns a gate on or drops a gate', async (context) => {
  const turnedOn = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_EXAMPLE_PATH, (text) =>
        text.replace('# ORDERS_CREATE_ENABLED=false', 'ORDERS_CREATE_ENABLED=true')
      ),
  });
  assert.equal(byId(checksFor(turnedOn), 'envExampleGates').status, STATUS.FAIL);

  const dropped = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_EXAMPLE_PATH, (text) =>
        text.replace('# STOCK_ADJUST_ENABLED=false', '')
      ),
  });
  assert.match(
    byId(checksFor(dropped), 'envExampleGates').detail,
    /STOCK_ADJUST_ENABLED is not documented/
  );
});

test('detects a new boolean flag and a changed default in the API env source', async (context) => {
  const newFlag = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_CONSTANTS_PATH, (text) =>
        text.replace(
          '  STOCK_ADJUST_ENABLED: ENV_FLAG,',
          '  STOCK_ADJUST_ENABLED: ENV_FLAG,\n  NEW_WRITES_ENABLED: ENV_FLAG,'
        )
      ),
  });
  const newFlagChecks = checksFor(newFlag);
  assert.match(byId(newFlagChecks, 'sourceDrift').detail, /NEW_WRITES_ENABLED is unknown/);
  assert.equal(byId(newFlagChecks, 'sourceDrift').status, STATUS.FAIL);
  assert.equal(byId(newFlagChecks, 'schemaClassification').status, STATUS.UNVERIFIED);

  const changedDefault = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_CONSTANTS_PATH, (text) =>
        text.replace(".default('false')", ".default('true')")
      ),
  });
  assert.match(
    byId(checksFor(changedDefault), 'sourceDrift').detail,
    /no longer defaults to false/
  );
});

test('an evidence path missing from HEAD but present untracked is blocked, not counted by existence', async (context) => {
  const missing = EVIDENCE_FILES[0];
  const root = await makeFixtureRepo(context, {
    omit: [missing],
    afterCommit: (fixtureRoot) =>
      writeFile(path.join(fixtureRoot, missing), 'untracked lookalike\n'),
  });
  assert.equal(await pathExists(path.join(root, missing)), true, 'the same-name file is on disk');
  const evidence = collectGitEvidence(root);
  assert.equal(evidence.fileStates[missing], 'untracked');
  const check = byId(checksFor(root, evidence), 'evidenceFiles');
  assert.equal(check.status, STATUS.FAIL);
  assert.match(check.detail, new RegExp(`${missing.replaceAll('.', '\\.')} \\(untracked\\)`));

  const absent = await makeFixtureRepo(context, { omit: [missing] });
  const absentCheck = byId(checksFor(absent), 'evidenceFiles');
  assert.equal(absentCheck.status, STATUS.FAIL);
  assert.match(absentCheck.detail, /\(absent\)/);
});

test('a read file that is untracked, modified or deleted relative to HEAD blocks the run', async (context) => {
  const untrackedRoot = await makeFixtureRepo(context, {
    omit: ['turbo.json'],
    afterCommit: (root) => writeFile(path.join(root, 'turbo.json'), '{"globalEnv":[]}\n'),
  });
  const untracked = byId(checksFor(untrackedRoot), 'sourceFilesTracked');
  assert.equal(untracked.status, STATUS.FAIL);
  assert.match(untracked.detail, /turbo\.json \(untracked\)/);

  const modifiedRoot = await makeFixtureRepo(context, {
    afterCommit: (root) => editFixtureFile(root, 'docs/releasing.md', (text) => `${text}edit\n`),
  });
  assert.match(
    byId(checksFor(modifiedRoot), 'sourceFilesTracked').detail,
    /releasing\.md \(modified\)/
  );
  assert.equal(byId(checksFor(modifiedRoot), 'commit').status, STATUS.FAIL);

  const deletedRoot = await makeFixtureRepo(context, {
    afterCommit: (root) => rm(path.join(root, 'apps/api/src/index.ts')),
  });
  assert.match(byId(checksFor(deletedRoot), 'sourceFilesTracked').detail, /index\.ts \(deleted\)/);

  const cleanRoot = await makeFixtureRepo(context);
  const clean = byId(checksFor(cleanRoot), 'sourceFilesTracked');
  assert.equal(clean.status, STATUS.PASS, clean.detail);
  assert.match(clean.detail, new RegExp(`${REPO_READ_FILES.length} files tracked`));
});

test('a file changed on disk under assume-unchanged is caught by content, not the stat cache', async (context) => {
  const root = await makeFixtureRepo(context, {
    afterCommit: async (fixtureRoot) => {
      const target = path.join(fixtureRoot, 'docs/releasing.md');
      const original = await readFile(target, 'utf8');
      await writeFile(target, original.replace('bad OTA', 'bad OTX'));
      fixtureGit(fixtureRoot, 'update-index', '--assume-unchanged', 'docs/releasing.md');
    },
  });
  assert.equal(fixtureGit(root, 'status', '--porcelain', '--untracked-files=no').trim(), '');
  const checks = checksFor(root);
  assert.equal(byId(checks, 'commit').status, STATUS.PASS, 'git status is blind to the change');
  assert.equal(byId(checks, 'sourceFilesTracked').status, STATUS.FAIL);
  assert.match(byId(checks, 'sourceFilesTracked').detail, /releasing\.md \(modified\)/);
});

test('rollback model fails when the API stops parsing env once at start', async (context) => {
  const root = await makeFixtureRepo(context, {
    edit: (fixtureRoot) =>
      editFixtureFile(fixtureRoot, 'apps/api/src/index.ts', (text) =>
        text.replace('const env = parseEnv(process.env);', 'const env = parseEnvLater();')
      ),
  });
  assert.equal(byId(checksFor(root), 'rollbackModel').status, STATUS.FAIL);
});

test('open items need a fresh review when a marker disappears or admission code appears in the commit', async (context) => {
  const markerGone = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(root, ENV_EXAMPLE_PATH, (text) =>
        text.replace('durable, authoritative receipt', 'receipt')
      ),
  });
  assert.equal(
    byId(checksFor(markerGone), 'open:manualOrderCreateRecovery').status,
    STATUS.UNVERIFIED
  );

  const noReader = await makeFixtureRepo(context);
  const noReaderCheck = byId(checksFor(noReader), 'open:admissionBudgets');
  assert.equal(noReaderCheck.status, STATUS.OPEN);
  assert.equal(noReaderCheck.title, 'Send admission-budget enforcement evidence');

  const withReader = await makeFixtureRepo(context, {
    edit: async (root) => {
      await mkdir(path.join(root, 'apps/api/src/modules/inbox'), { recursive: true });
      await writeFile(
        path.join(root, 'apps/api/src/modules/inbox/admission.ts'),
        'export const limit = process.env.INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE;\n'
      );
    },
  });
  const admission = byId(checksFor(withReader), 'open:admissionBudgets');
  assert.equal(admission.status, STATUS.UNVERIFIED);
  assert.match(admission.detail, /admission\.ts/);
  assert.match(admission.detail, /runtime enforcement is UNVERIFIED/);
  assert.equal(admission.title, 'Send admission-budget enforcement evidence');
  assert.ok(!/not enforced/i.test(admission.title));

  const envModuleOnly = await makeFixtureRepo(context, {
    edit: (root) =>
      editFixtureFile(
        root,
        ENV_CONSTANTS_PATH,
        (text) => `${text}// INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE\n`
      ),
  });
  assert.equal(byId(checksFor(envModuleOnly), 'open:admissionBudgets').status, STATUS.OPEN);
});

test('git never inherits the caller environment: hostile GIT_* overrides are ignored', async (context) => {
  const holder = await mkdtemp(path.join(tmpdir(), 'release-readiness-hostile-'));
  context.after(() => rm(holder, { force: true, recursive: true }));
  const marker = path.join(holder, 'fsmonitor-ran');
  const hook = await writeMarkerScript(holder, 'hook.sh', marker);
  const decoy = path.join(holder, 'decoy');
  await mkdir(decoy);
  execFileSync('git', ['init', '-q', decoy], {
    env: { ...pathOnlyEnv(), GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const root = await makeFixtureRepo(context);
  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv()));

  const result = await withProcessEnv(
    {
      GIT_DIR: path.join(decoy, '.git'),
      GIT_WORK_TREE: '/nonexistent',
      GIT_INDEX_FILE: '/nonexistent/index',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'core.fsmonitor',
      GIT_CONFIG_VALUE_0: hook,
      GIT_EXTERNAL_DIFF: hook,
      GIT_ASKPASS: hook,
    },
    () => runMain(['--env-file', envFile, '--repo-root', root])
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /commit [0-9a-f]{40} tree [0-9a-f]{40}/);
  assert.equal(await pathExists(marker), false, 'no inherited override ran a command');
});

test('building the git environment reads only PATH by name and never enumerates the process environment', async (context) => {
  const root = await makeFixtureRepo(context);
  const realEnv = process.env;
  const accessed = new Set();
  let enumerated = false;
  const watched = new Proxy(realEnv, {
    get(target, property, receiver) {
      if (typeof property === 'string') accessed.add(property);
      return Reflect.get(target, property, receiver);
    },
    ownKeys(target) {
      enumerated = true;
      return Reflect.ownKeys(target);
    },
  });
  process.env = watched;
  try {
    const evidence = collectGitEvidence(root);
    assert.equal(evidence.available, true);
  } finally {
    process.env = realEnv;
  }
  assert.equal(enumerated, false, 'process.env was never enumerated');
  assert.ok(accessed.has('PATH'), 'PATH was read by name');
});

test('a local core.fsmonitor command is neutralized and never runs', async (context) => {
  const holder = await mkdtemp(path.join(tmpdir(), 'release-readiness-fsmonitor-'));
  context.after(() => rm(holder, { force: true, recursive: true }));
  const marker = path.join(holder, 'fsmonitor-ran');
  const hook = await writeMarkerScript(holder, 'hook.sh', marker);
  const root = await makeFixtureRepo(context, {
    afterCommit: async (fixtureRoot) => {
      fixtureGit(fixtureRoot, 'config', 'core.fsmonitor', hook);
      fixtureGit(fixtureRoot, 'config', 'core.hooksPath', path.join(holder, 'hooks'));
      await utimes(path.join(fixtureRoot, 'turbo.json'), new Date(), new Date());
    },
  });
  const checks = checksFor(root);
  assert.equal(byId(checks, 'commit').status, STATUS.PASS, byId(checks, 'commit').detail);
  assert.equal(await pathExists(marker), false, 'the configured fsmonitor command did not run');
  try {
    execFileSync('git', ['-C', root, 'status', '--porcelain'], {
      stdio: 'ignore',
      env: { ...pathOnlyEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  } catch {
    // Some git versions reject a hook that prints nothing. Only the marker matters for the control.
  }
  context.diagnostic(
    `control: unsanitized git status ran the fsmonitor hook: ${await pathExists(marker)}`
  );
});

test('a configured filter driver is never executed and the run is UNVERIFIED', async (context) => {
  const holder = await mkdtemp(path.join(tmpdir(), 'release-readiness-filter-'));
  context.after(() => rm(holder, { force: true, recursive: true }));
  const marker = path.join(holder, 'filter-ran');
  const cleanFilter = await writeMarkerScript(holder, 'clean.sh', marker, 'cat\n');
  const root = await makeFixtureRepo(context, {
    edit: (fixtureRoot) => writeFile(path.join(fixtureRoot, '.gitattributes'), '* filter=probe\n'),
    afterCommit: async (fixtureRoot) => {
      fixtureGit(fixtureRoot, 'config', 'filter.probe.clean', cleanFilter);
      for (const file of ['turbo.json', 'docs/releasing.md', ENV_EXAMPLE_PATH]) {
        await utimes(path.join(fixtureRoot, file), new Date(), new Date());
      }
    },
  });
  const evidence = collectGitEvidence(root);
  assert.equal(evidence.available, true);
  assert.equal(evidence.trackedChanges, null);
  assert.match(evidence.statusSkipped, /filter drivers/);
  const checks = checksFor(root, evidence);
  assert.equal(byId(checks, 'commit').status, STATUS.UNVERIFIED);
  assert.match(byId(checks, 'commit').detail, /filter drivers/);
  assert.equal(await pathExists(marker), false, 'the configured clean filter did not run');
  assert.equal(
    byId(checks, 'sourceFilesTracked').status,
    STATUS.PASS,
    'content is judged without filters'
  );

  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv()));
  const result = runCli(['--env-file', envFile, '--repo-root', root]);
  assert.equal(result.status, 1);
  assert.equal(await pathExists(marker), false, 'the CLI did not run the filter either');
  try {
    execFileSync('git', ['-C', root, 'status', '--porcelain'], {
      stdio: 'ignore',
      env: { ...pathOnlyEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    });
  } catch {
    // The control run is best effort.
  }
  context.diagnostic(`control: unsanitized git status ran the filter: ${await pathExists(marker)}`);
});

test('config checks pass a synthetic, no-provider, all-gates-off environment', () => {
  const checks = runConfigChecks(sourceOf(validEnv({ ORDERS_CREATE_ENABLED: 'false' })), {
    repoRoot: repositoryRoot,
  });
  assert.deepEqual(
    checks.map((check) => check.status),
    Array(checks.length).fill(STATUS.PASS)
  );
  assert.match(byId(checks, 'gatesOff').detail, /ORDERS_CREATE_ENABLED=off,/);
});

test('missing, placeholder and malformed required config fails without echoing values', () => {
  const missing = runConfigChecks(sourceOf({}), { repoRoot: repositoryRoot });
  assert.match(
    byId(missing, 'requiredConfig').detail,
    /DATABASE_URL is missing.*BETTER_AUTH_SECRET is missing/
  );

  const bad = runConfigChecks(
    sourceOf(
      validEnv({
        DATABASE_URL: 'postgres://USER:PASSWORD@HOST:5432/DATABASE',
        REDIS_URL: `http://${SECRET}`,
        BETTER_AUTH_SECRET: 'short',
        BETTER_AUTH_URL: `not a url ${SECRET}`,
      })
    ),
    { repoRoot: repositoryRoot }
  );
  const detail = byId(bad, 'requiredConfig').detail;
  assert.equal(byId(bad, 'requiredConfig').status, STATUS.FAIL);
  assert.match(detail, /DATABASE_URL still holds the template placeholder/);
  assert.match(detail, /REDIS_URL is not a redis URL/);
  assert.match(detail, /BETTER_AUTH_SECRET is shorter than 32 characters/);
  assert.match(detail, /BETTER_AUTH_URL is not an http\(s\) origin/);
  assert.ok(!JSON.stringify(bad).includes(SECRET));
});

test('every rollout gate fails closed when open, invalid or padded', () => {
  for (const gate of ROLLOUT_GATES) {
    for (const [value, expected] of [
      ['true', /open.*/],
      [' true ', /open.*/],
      ['TRUE', /not true or false/],
      ['1', /not true or false/],
    ]) {
      const check = byId(
        runConfigChecks(sourceOf(validEnv({ [gate]: value })), { repoRoot: repositoryRoot }),
        'gatesOff'
      );
      assert.equal(check.status, STATUS.FAIL, `${gate}=${value}`);
      assert.match(check.detail, expected);
      assert.ok(check.detail.includes(gate));
    }
    for (const value of ['false', '', '   ']) {
      const check = byId(
        runConfigChecks(sourceOf(validEnv({ [gate]: value })), { repoRoot: repositoryRoot }),
        'gatesOff'
      );
      assert.equal(check.status, STATUS.PASS, `${gate}=${JSON.stringify(value)}`);
    }
  }
});

test('partly set groups and conflicting web URLs fail', () => {
  const partial = runConfigChecks(
    sourceOf(
      validEnv({
        GOOGLE_CLIENT_ID: 'x',
        MAILEROO_SENDING_KEY: 'y',
        STORAGE_BUCKET: 'b',
        INBOX_SECRETS_KEY_ID: 'k',
        SELLERSET_WEB_URL: 'http://localhost:1',
        SELLERDESK_WEB_URL: 'http://localhost:2',
      })
    ),
    { repoRoot: repositoryRoot }
  );
  const detail = byId(partial, 'pairedConfig').detail;
  assert.equal(byId(partial, 'pairedConfig').status, STATUS.FAIL);
  for (const group of [
    'GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET',
    'MAILEROO_SENDING_KEY, MAIL_FROM_EMAIL',
    'STORAGE_BUCKET, STORAGE_ACCESS_KEY_ID',
    'INBOX_SECRETS_ENCRYPTION_KEY, INBOX_SECRETS_KEY_ID',
    'differ',
  ]) {
    assert.ok(detail.includes(group), group);
  }
});

test('any provider or provider-adjacent name fails by name only', () => {
  for (const name of PROVIDER_NAMES) {
    const checks = runConfigChecks(sourceOf(validEnv({ [name]: SECRET })), {
      repoRoot: repositoryRoot,
    });
    const check = byId(checks, 'noProvider');
    assert.equal(check.status, STATUS.FAIL, name);
    assert.ok(check.detail.includes(name));
    assert.ok(!JSON.stringify(checks).includes(SECRET));
  }
});

test('production markers fail and remote hosts need an explicit synthetic attestation', () => {
  const production = runConfigChecks(sourceOf(validEnv({ NODE_ENV: 'Production' })), {
    repoRoot: repositoryRoot,
    declareSynthetic: true,
  });
  assert.equal(byId(production, 'noProduction').status, STATUS.FAIL);

  const remote = {
    DATABASE_URL: `postgres://u:${SECRET}@db.example.invalid:5432/x`,
    CORS_ORIGIN: 'http://localhost:8081, https://app.example.invalid',
  };
  const unattested = byId(
    runConfigChecks(sourceOf(validEnv(remote)), { repoRoot: repositoryRoot }),
    'noProduction'
  );
  assert.equal(unattested.status, STATUS.UNVERIFIED);
  assert.match(unattested.detail, /DATABASE_URL, CORS_ORIGIN/);
  assert.ok(!unattested.detail.includes('example.invalid'));
  const attested = byId(
    runConfigChecks(sourceOf(validEnv(remote)), {
      repoRoot: repositoryRoot,
      declareSynthetic: true,
    }),
    'noProduction'
  );
  assert.equal(attested.status, STATUS.PASS);
  assert.match(attested.detail, /not verified by this script/);
});

test('repeated known names and malformed lines fail the env source check', () => {
  const parsed = parseEnvText(
    'ORDERS_CREATE_ENABLED=false\nORDERS_CREATE_ENABLED=true\nbroken line\n'
  );
  const check = byId(runConfigChecks(parsed, { repoRoot: repositoryRoot }), 'envSource');
  assert.equal(check.status, STATUS.FAIL);
  assert.match(check.detail, /lines that are not NAME=value: 3/);
  assert.match(check.detail, /names set more than once: ORDERS_CREATE_ENABLED/);
});

test('the report states its limits, shows the commit and never prints a secret', () => {
  const report = runReleaseReadiness({
    repoRoot: repositoryRoot,
    source: sourceOf(validEnv({ META_APP_SECRET: SECRET })),
    sourceLabel: 'env file x',
    gitEvidence: CLEAN_GIT,
  });
  const text = formatReport(report);
  assert.equal(report.verdict, 'blocked');
  assert.match(text, /does NOT certify production readiness or provider readiness/);
  assert.match(text, /No network, database, Redis, provider, cloud or deployment access/);
  assert.match(text, /Verdict: BLOCKED/);
  assert.ok(!text.includes(SECRET) && !JSON.stringify(report).includes(SECRET));
});

test('argument parsing refuses ambiguous or missing env sources without echoing input', () => {
  assert.match(parseArgs([]).error, /choose an env source/);
  assert.match(parseArgs(['--env-file', 'a', '--process-env']).error, /choose one/);
  assert.match(parseArgs(['--env-file']).error, /needs a value/);
  assert.equal(parseArgs([`--${SECRET}`]).error, 'unknown argument');
  assert.equal(parseArgs(['--process-env', '--json']).options.json, true);
});

test('main reports a usage error and an unreadable file with exit code 2 and no path echo', () => {
  const errors = [];
  const io = { stdout: () => {}, stderr: (text) => errors.push(text), processEnv: {} };
  assert.equal(main([], io), 2);
  assert.equal(main(['--env-file', `/nonexistent/${SECRET}.env`], io), 2);
  assert.ok(!errors.join('').includes(SECRET));
});

test('a clean fixture commit with a synthetic env exits 0 and an open gate exits 1', async (context) => {
  const root = await makeFixtureRepo(context);
  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv({ ORDERS_CREATE_ENABLED: 'false' })));

  const ok = runMain(['--env-file', envFile, '--repo-root', root]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /Verdict: CHECKLIST PASSED/);
  assert.match(ok.stdout, /Not production-ready/);
  assert.match(ok.stdout, /commit [0-9a-f]{40} tree [0-9a-f]{40}/);
  assert.ok(!ok.stdout.includes(SECRET) && !ok.stderr.includes(SECRET));

  await writeFile(envFile, toEnvText(validEnv({ INBOX_OUTBOUND_SENDER_ENABLED: 'true' })));
  const blocked = runMain(['--env-file', envFile, '--repo-root', root]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stdout, /\[FAIL\] Every rollout gate is off/);
  assert.match(blocked.stdout, /INBOX_OUTBOUND_SENDER_ENABLED/);
  assert.ok(!blocked.stdout.includes(SECRET));
});

test('the real CLI uses the reviewed pin, so a fixture with different env constants is UNVERIFIED', async (context) => {
  const root = await makeFixtureRepo(context);
  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv()));
  const result = runCli(['--env-file', envFile, '--repo-root', root]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /\[UNVERIFIED\] Env constants match the reviewed source/);
  assert.match(result.stdout, /\[UNVERIFIED\] Every API env schema key is explicitly classified/);
});

test('CLI blocks when the fixture tracked files differ from the commit', async (context) => {
  const root = await makeFixtureRepo(context, {
    afterCommit: (fixtureRoot) => editFixtureFile(fixtureRoot, 'turbo.json', (text) => `${text}\n`),
  });
  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv()));
  const result = runCli(['--env-file', envFile, '--repo-root', root]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /\[FAIL\] Evidence is tied to one clean commit/);
  assert.match(result.stdout, /\[FAIL\] Files read by this run are tracked in HEAD/);
});

test('CLI blocks a non-git directory as unverified', async (context) => {
  const root = await makeFixtureRepo(context, { git: false });
  const envFile = path.join(root, 'synthetic.env');
  await writeFile(envFile, toEnvText(validEnv()));
  const result = runCli(['--env-file', envFile, '--repo-root', root]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /\[UNVERIFIED\] Evidence is tied to one clean commit/);
  assert.match(result.stdout, /\[UNVERIFIED\] Rollback and readiness evidence files are tracked/);
});

test('--process-env reads only known and schema names and ignores everything else', async (context) => {
  const root = await makeFixtureRepo(context);
  const env = { ...validEnv(), UNRELATED_TOKEN: SECRET };
  const ok = runMain(['--process-env', '--repo-root', root], env);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.ok(!ok.stdout.includes(SECRET) && !ok.stdout.includes('UNRELATED_TOKEN'));

  const open = runMain(['--process-env', '--repo-root', root, '--json'], {
    ...env,
    CATALOG_WRITES_ENABLED: 'true',
  });
  assert.equal(open.status, 1);
  const report = JSON.parse(open.stdout);
  assert.equal(report.verdict, 'blocked');
  assert.equal(byId(report.checks, 'gatesOff').status, STATUS.FAIL);
  assert.ok(!open.stdout.includes(SECRET));

  const spawned = runCli(['--process-env', '--repo-root', root], env);
  assert.ok(!spawned.stdout.includes(SECRET) && !spawned.stdout.includes('UNRELATED_TOKEN'));
});

test('CLI with no env source exits 2 and prints usage to stderr only', () => {
  const result = runCli([]);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /choose an env source/);
});

test('the real unfilled template is blocked, with its gates and provider names still clean', () => {
  const result = runCli(['--env-file', path.join(repositoryRoot, ENV_EXAMPLE_PATH), '--json']);
  const report = JSON.parse(result.stdout);
  assert.equal(result.status, 1, 'the unfilled template must not pass');
  assert.equal(byId(report.checks, 'requiredConfig').status, STATUS.FAIL);
  assert.equal(byId(report.checks, 'gatesOff').status, STATUS.PASS);
  assert.equal(byId(report.checks, 'noProvider').status, STATUS.PASS);
});
