#!/usr/bin/env node
// Offline, fail-closed release-readiness checklist for synthetic (no-provider) deployments.
// It reads repository files and one environment source, prints names and verdicts only, and never
// contacts a network, database, Redis, provider or cloud service. It does not certify production.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const STATUS = Object.freeze({
  PASS: 'PASS',
  FAIL: 'FAIL',
  UNVERIFIED: 'UNVERIFIED',
  OPEN: 'OPEN',
});

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ENV_CONSTANTS_PATH = 'apps/api/src/env/constants.ts';
export const ENV_EXAMPLE_PATH = 'apps/api/.env.example';
const API_CONSTANTS_PATH = 'apps/api/src/constants.ts';
const API_INDEX_PATH = 'apps/api/src/index.ts';
const API_SRC_PATH = 'apps/api/src';
const TURBO_PATH = 'turbo.json';
const RELEASING_DOC_PATH = 'docs/releasing.md';

/** The four classes every API env schema key must belong to. */
export const ENV_CLASS = Object.freeze({
  REQUIRED: 'required',
  OPTIONAL: 'optionalNonProvider',
  GATE: 'gate',
  PROVIDER: 'providerAdjacent',
});

/** Lists the names of one class as [name, class] pairs so the map below reads as four plain lists. */
function classify(envClass, names) {
  return names.map((name) => [name, envClass]);
}

/**
 * Explicit classification of every key in the API ENV_SCHEMA. A schema key missing here, or listed here but
 * missing from the schema, makes the run UNVERIFIED, so a new or removed key always needs a human decision.
 */
export const ENV_CLASSIFICATION = Object.freeze(
  Object.fromEntries([
    ...classify(ENV_CLASS.REQUIRED, [
      'DATABASE_URL',
      'REDIS_URL',
      'BETTER_AUTH_SECRET',
      'BETTER_AUTH_URL',
    ]),
    ...classify(ENV_CLASS.GATE, [
      'INBOX_LOOPS_ENABLED',
      'INBOX_OUTBOUND_SENDER_ENABLED',
      'ORDERS_CREATE_ENABLED',
      'ORDERS_MANUAL_CREATE_ENABLED',
      'CATALOG_WRITES_ENABLED',
      'STOCK_ADJUST_ENABLED',
    ]),
    ...classify(ENV_CLASS.OPTIONAL, [
      'APP_SCHEME',
      'MAIL_FROM_NAME',
      'REDIS_RATE_LIMIT_PREFIX',
      'AUTH_TRUSTED_PROXY_IP_HEADER',
      'API_PORT',
      'CORS_ORIGIN',
      'INBOX_WINDOW_SAFETY_MARGIN_SECONDS',
      'INBOX_WINDOW_CLOSING_SOON_SECONDS',
      'INBOX_OUTBOX_STALE_AFTER_SECONDS',
      'INBOX_WEBHOOK_MAX_BYTES',
      'INBOX_SEND_LIMIT_PER_MEMBER_PER_MINUTE',
      'INBOX_SEND_LIMIT_PER_WORKSPACE_PER_MINUTE',
      'STORAGE_FORCE_PATH_STYLE',
      'INBOX_ATTACHMENT_LIMITS',
      'INBOX_SIGNED_URL_TTL_SECONDS',
      'INBOX_SIGNED_UPLOAD_URL_TTL_SECONDS',
      'PUBLIC_API_URL',
      'SELLERSET_WEB_URL',
      'SELLERDESK_WEB_URL',
    ]),
    ...classify(ENV_CLASS.PROVIDER, [
      'META_APP_ID',
      'META_APP_SECRET',
      'META_WEBHOOK_VERIFY_TOKEN',
      'META_GRAPH_API_VERSION',
      'INSTAGRAM_APP_ID',
      'INSTAGRAM_APP_SECRET',
      'INBOX_SECRETS_ENCRYPTION_KEY',
      'INBOX_SECRETS_KEY_ID',
      'INBOX_SECRETS_PREVIOUS_KEYS',
      'GOOGLE_CLIENT_ID',
      'GOOGLE_CLIENT_SECRET',
      'FACEBOOK_CLIENT_ID',
      'FACEBOOK_CLIENT_SECRET',
      'MAILEROO_SENDING_KEY',
      'MAIL_FROM_EMAIL',
      'STORAGE_BUCKET',
      'STORAGE_ENDPOINT',
      'STORAGE_REGION',
      'STORAGE_ACCESS_KEY_ID',
      'STORAGE_SECRET_ACCESS_KEY',
    ]),
  ])
);

/** Returns the classified names of one class, in declaration order. */
function namesOfClass(envClass) {
  return Object.keys(ENV_CLASSIFICATION).filter((name) => ENV_CLASSIFICATION[name] === envClass);
}

/** Rollout gates that must be off. Each one is a boolean flag the API reads once at process start. */
export const ROLLOUT_GATES = namesOfClass(ENV_CLASS.GATE);

/** Boolean flags in the env schema that are not rollout gates. They are classified as optional. */
export const NON_GATE_FLAGS = ['STORAGE_FORCE_PATH_STYLE'];

/** Names every API process needs, whatever the feature set. */
export const BASE_REQUIRED_NAMES = namesOfClass(ENV_CLASS.REQUIRED);

/** Provider or provider-adjacent names. Any of them set means the config is not a no-provider one. */
export const PROVIDER_NAMES = namesOfClass(ENV_CLASS.PROVIDER);

/** URL-valued names whose hosts are classified as loopback or not. */
const HOST_CLASSIFIED_NAMES = [
  'DATABASE_URL',
  'REDIS_URL',
  'BETTER_AUTH_URL',
  'CORS_ORIGIN',
  'PUBLIC_API_URL',
  'SELLERSET_WEB_URL',
  'SELLERDESK_WEB_URL',
];

/** Environment markers read by this script that are not API schema keys. */
export const NON_SCHEMA_NAMES = ['APP_ENV', 'NODE_ENV'];

/** Every name this script reads by default. The process environment is only ever read through allowlists. */
export const KNOWN_NAMES = [...Object.keys(ENV_CLASSIFICATION), ...NON_SCHEMA_NAMES];

/** Repository files that hold rollback and readiness evidence. Existence is checked, not test results. */
export const EVIDENCE_FILES = [
  'docs/order-management/apiClientReleaseRegression.md',
  'docs/order-management/stockAdjustmentRollout.md',
  'docs/order-management/manualOrderCreateRecoveryBlocker.md',
  'docs/unified-inbox/receipt-crash-recovery-acceptance.md',
  'apps/api/__tests__/db/apiClientReleaseRegression.test.ts',
  'apps/api/__tests__/db/apiClientRollbackAcceptance.test.ts',
  'apps/api/__tests__/db/apiClientRestartAcceptance.test.ts',
  'apps/api/__tests__/db/receiptHealth.test.ts',
  'apps/api/__tests__/db/webhookCrashRecovery.test.ts',
  'apps/api/__tests__/env/index.test.ts',
];

/** Known unresolved items. Each needs its documented marker to still be present, or it is re-reviewed. */
export const OPEN_ITEMS = [
  {
    id: 'senderPreLiveGates',
    summary:
      'Outbound sender pre-live gates are still listed as unsigned-off in the env template: recipient revalidation, rollback and drain recovery, verified admission budgets',
    file: ENV_EXAMPLE_PATH,
    marker: 'Do NOT enable it in production until these pre-live gates are done',
  },
  {
    id: 'orderRetentionErasure',
    summary: 'Order retention and erasure pathway is not confirmed, so order writes stay off',
    file: ENV_EXAMPLE_PATH,
    marker: 'governed, audited order retention and erasure pathway',
  },
  {
    id: 'manualOrderCreateRecovery',
    summary:
      'Durable order receipt and reconciliation is absent, so manual order creation stays off',
    file: ENV_EXAMPLE_PATH,
    marker: 'durable, authoritative receipt',
  },
  {
    id: 'stockAdjustReconciliation',
    summary:
      'A lost-response stock adjustment cannot yet be reconciled, so stock adjustment stays off',
    file: ENV_EXAMPLE_PATH,
    marker: 'lost-response adjustment can be reconciled',
  },
  {
    id: 'metaProviderUnverified',
    summary: 'Meta provider readiness is unverified; no provider was contacted or verified',
    file: 'docs/unified-inbox/receipt-crash-recovery-acceptance.md',
    marker: 'still reports Meta unverified',
  },
];

/**
 * SHA-256 of the reviewed apps/api/src/env/constants.ts (CRLF normalised to LF). Key extraction below is a text
 * scan, so it could miss a quoted key, a spread or a re-indented key while still matching the rest. Any change to
 * that file therefore needs a human to re-review the classification and update this pin.
 */
export const ENV_CONSTANTS_REVIEWED_SHA256 =
  '0684c0ab99aefbc279d7d8548585b1347ec1c58b5cd18124295f960915e0fb92';

/** Hashes env constants text the way the reviewed pin was computed. */
export function hashEnvConstants(text) {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

/** Repository files whose text this run reads. Each must be tracked in HEAD and identical to it. */
export const REPO_READ_FILES = [
  ...new Set([
    ENV_CONSTANTS_PATH,
    ENV_EXAMPLE_PATH,
    API_CONSTANTS_PATH,
    API_INDEX_PATH,
    TURBO_PATH,
    RELEASING_DOC_PATH,
    ...OPEN_ITEMS.map((item) => item.file),
  ]),
];

/** Every repository path this run depends on, read or only checked for existence in HEAD. */
export const REPO_FILES = [...new Set([...EVIDENCE_FILES, ...REPO_READ_FILES])];

/** Builds one check result from its identity, status and a names-only detail line. */
function makeCheck(id, title, status, detail) {
  return { id, title, status, detail };
}

/** Reads a repository file as text, or returns null when it is missing or unreadable. */
function readRepoFile(repoRoot, relativePath) {
  try {
    return readFileSync(path.join(repoRoot, relativePath), 'utf8');
  } catch {
    return null;
  }
}

/** Parses dotenv-style text into values, duplicate names and malformed line numbers. Values are never echoed. */
export function parseEnvText(text) {
  const values = {};
  const duplicates = new Set();
  const malformedLines = [];
  text.split(/\r?\n/).forEach((rawLine, index) => {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) return;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (!match) {
      malformedLines.push(index + 1);
      return;
    }
    const [, name, rawValue] = match;
    let value = rawValue.trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '');
    }
    if (Object.hasOwn(values, name)) duplicates.add(name);
    values[name] = value;
  });
  return { values, duplicates: [...duplicates].sort(), malformedLines };
}

/** Reads the allowlisted names (plus any extra schema names) from the process environment, nothing else. */
export function readProcessEnvNames(processEnv, extraNames = []) {
  const values = {};
  for (const name of new Set([...KNOWN_NAMES, ...extraNames])) {
    if (processEnv[name] !== undefined) values[name] = processEnv[name];
  }
  return { values, duplicates: [], malformedLines: [] };
}

/** Trims a value the way the API startup does and treats blank as unset. */
function readValue(values, name) {
  const raw = values[name];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

/** Parses a URL without ever surfacing the value or the parser's message. */
function parseUrlQuietly(value) {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** Reports whether a host name is a loopback address. */
function isLoopbackHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

/** Arguments placed before every git subcommand so no configured helper, hook or monitor can run. */
const GIT_SAFE_ARGS = [
  '--no-optional-locks',
  '--literal-pathspecs',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.hooksPath=/dev/null',
];

/** Builds the only environment git may see: the search path plus fixed safety settings, nothing inherited. */
function buildGitEnv() {
  // Only the search path is read, by name. The rest of the process environment is never enumerated or copied.
  // eslint-disable-next-line turbo/no-undeclared-env-vars -- PATH is needed to locate the git binary
  const searchPath = process.env.PATH;
  return {
    ...(searchPath === undefined ? {} : { PATH: searchPath }),
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
}

/** Runs git in a repository root with the safe arguments and the scrubbed environment, returning stdout. */
function runGit(repoRoot, args) {
  return execFileSync('git', [...GIT_SAFE_ARGS, '-C', repoRoot, ...args], {
    encoding: 'utf8',
    env: buildGitEnv(),
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 256 * 1024 * 1024,
    timeout: 60000,
  });
}

/** Reports whether the repository configures any filter driver, which status could otherwise execute. */
function hasFilterDrivers(repoRoot) {
  try {
    runGit(repoRoot, ['config', '--get-regexp', '^filter\\.']);
    return true;
  } catch (error) {
    if (error && error.status === 1) return false;
    throw error;
  }
}

/** Reads each path's blob id in the given commit. Only paths tracked in that commit appear. */
function readHeadBlobIds(repoRoot, commit, paths) {
  const output = runGit(repoRoot, ['ls-tree', '-r', '-z', commit, '--', ...paths]);
  const blobIds = new Map();
  for (const entry of output.split('\0').filter(Boolean)) {
    const [meta, filePath] = entry.split('\t');
    blobIds.set(filePath, meta.split(' ')[2]);
  }
  return blobIds;
}

/** Classifies one path against the commit: match, modified, deleted, untracked or absent. */
function classifyPathState(repoRoot, repoPath, blobIds) {
  const fullPath = path.join(repoRoot, repoPath);
  let stats = null;
  try {
    stats = lstatSync(fullPath);
  } catch {
    stats = null;
  }
  if (!blobIds.has(repoPath)) return stats ? 'untracked' : 'absent';
  if (!stats) return 'deleted';
  if (!stats.isFile()) return 'modified';
  const workingId = runGit(repoRoot, ['hash-object', '--no-filters', '--', repoPath]).trim();
  return workingId === blobIds.get(repoPath) ? 'match' : 'modified';
}

/**
 * Collects the exact commit, tree, tracked-file cleanliness and per-path state of the repository.
 * Paths are judged against the commit object, never by whether a file merely exists on disk.
 */
export function collectGitEvidence(repoRoot, paths = REPO_FILES) {
  try {
    const topLevel = realpathSync(runGit(repoRoot, ['rev-parse', '--show-toplevel']).trim());
    if (topLevel !== realpathSync(repoRoot)) return { available: false, reason: 'not a repo root' };
    const commit = runGit(repoRoot, ['rev-parse', 'HEAD']).trim();
    const tree = runGit(repoRoot, ['rev-parse', `${commit}^{tree}`]).trim();
    const filterDrivers = hasFilterDrivers(repoRoot);
    const trackedChanges = filterDrivers
      ? null
      : runGit(repoRoot, [
          'status',
          '--porcelain',
          '--untracked-files=no',
          '--ignore-submodules=all',
        ])
          .split('\n')
          .filter(Boolean).length;
    const untracked = runGit(repoRoot, ['ls-files', '--others', '--exclude-standard'])
      .split('\n')
      .filter(Boolean).length;
    const blobIds = readHeadBlobIds(repoRoot, commit, paths);
    const fileStates = Object.fromEntries(
      paths.map((file) => [file, classifyPathState(repoRoot, file, blobIds)])
    );
    return {
      available: true,
      commit,
      tree,
      trackedChanges,
      untracked,
      fileStates,
      statusSkipped: filterDrivers ? 'repository config defines filter drivers' : null,
    };
  } catch {
    return { available: false, reason: 'git unavailable or not a repository' };
  }
}

/** Lists API source files in the given commit, outside the env module, that mention the send limits. */
function findAdmissionReaders(repoRoot, commit) {
  try {
    const output = runGit(repoRoot, [
      'grep',
      '-l',
      '--fixed-strings',
      '-e',
      'INBOX_SEND_LIMIT_PER_',
      commit,
      '--',
      API_SRC_PATH,
    ]);
    return output
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(commit.length + 1))
      .filter((file) => !file.startsWith(`${API_SRC_PATH}/env/`));
  } catch (error) {
    return error && error.status === 1 ? [] : null;
  }
}

/** Reads the facts this script mirrors from the API env source so that drift is detected, not assumed. */
export function readEnvSourceFacts(repoRoot) {
  const text = readRepoFile(repoRoot, ENV_CONSTANTS_PATH);
  if (text === null) return null;
  const flagNames = [...text.matchAll(/^\s*([A-Z0-9_]+):\s*ENV_FLAG,/gm)].map((match) => match[1]);
  const defaultsToFalse =
    /const ENV_FLAG = z\s*\.enum\(\['true', 'false'\]\)\s*\.default\('false'\)/.test(text);
  const togetherBlock = /INBOX_REQUIRED_TOGETHER = \[([\s\S]*?)\] as const;/.exec(text)?.[1] ?? '';
  const togetherGroups = [...togetherBlock.matchAll(/\[([^[\]]+)\]/g)].map((match) =>
    [...match[1].matchAll(/'([A-Z0-9_]+)'/g)].map((name) => name[1])
  );
  const schemaBlock = /export const ENV_SCHEMA = z\.object\(\{\n([\s\S]*?)\n\}\);/.exec(text)?.[1];
  const schemaNames =
    schemaBlock === undefined
      ? null
      : [...schemaBlock.matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_]*):/gm)].map((match) => match[1]);
  const apiConstants = readRepoFile(repoRoot, API_CONSTANTS_PATH) ?? '';
  const providers = /OAUTH_PROVIDER_IDS = \[([^\]]*)\]/.exec(apiConstants)?.[1] ?? '';
  const oauthProviders = [...providers.matchAll(/'([a-z]+)'/g)].map((match) => match[1]);
  return { flagNames, defaultsToFalse, togetherGroups, schemaNames, oauthProviders };
}

/** Returns the schema keys that have no classification, and the classified keys the schema no longer has. */
function diffSchemaClassification(schemaNames) {
  const schema = new Set(schemaNames);
  return {
    unclassified: [...schema].filter((name) => !Object.hasOwn(ENV_CLASSIFICATION, name)),
    removed: Object.keys(ENV_CLASSIFICATION).filter((name) => !schema.has(name)),
  };
}

/** Fails closed unless the env constants are exactly the source whose keys were reviewed and classified. */
function checkEnvSourcePin(repoRoot, expectedSha256) {
  const title = 'Env constants match the reviewed source';
  const text = readRepoFile(repoRoot, ENV_CONSTANTS_PATH);
  if (text === null) {
    return makeCheck(
      'envSourcePin',
      title,
      STATUS.UNVERIFIED,
      `${ENV_CONSTANTS_PATH} is unreadable`
    );
  }
  const actual = hashEnvConstants(text);
  return actual === expectedSha256
    ? makeCheck(
        'envSourcePin',
        title,
        STATUS.PASS,
        `${ENV_CONSTANTS_PATH} sha256 ${actual.slice(0, 16)}... equals the reviewed pin`
      )
    : makeCheck(
        'envSourcePin',
        title,
        STATUS.UNVERIFIED,
        `${ENV_CONSTANTS_PATH} sha256 ${actual.slice(0, 16)}... differs from the reviewed pin ${expectedSha256.slice(0, 16)}...; re-review every key, quoting, spread and indentation, then update ENV_CONSTANTS_REVIEWED_SHA256`
      );
}

/** Fails closed unless every actual ENV_SCHEMA key is explicitly classified and no classified key vanished. */
function checkSchemaClassification(repoRoot, sourceIsReviewed) {
  const title = 'Every API env schema key is explicitly classified';
  const facts = readEnvSourceFacts(repoRoot);
  if (facts === null) {
    return makeCheck(
      'schemaClassification',
      title,
      STATUS.UNVERIFIED,
      `${ENV_CONSTANTS_PATH} is unreadable`
    );
  }
  if (facts.schemaNames === null || facts.schemaNames.length === 0) {
    return makeCheck(
      'schemaClassification',
      title,
      STATUS.UNVERIFIED,
      'no ENV_SCHEMA keys could be extracted; the source layout changed and needs a fresh review'
    );
  }
  const { unclassified, removed } = diffSchemaClassification(facts.schemaNames);
  const problems = [];
  if (unclassified.length > 0) {
    problems.push(`schema keys with no classification: ${unclassified.join(', ')}`);
  }
  if (removed.length > 0) {
    problems.push(`classified keys no longer in the schema: ${removed.join(', ')}`);
  }
  if (problems.length > 0) {
    return makeCheck('schemaClassification', title, STATUS.UNVERIFIED, problems.join('; '));
  }
  if (!sourceIsReviewed) {
    return makeCheck(
      'schemaClassification',
      title,
      STATUS.UNVERIFIED,
      'the extracted keys are all classified, but the env constants differ from the reviewed pin, so the extraction cannot be trusted'
    );
  }
  const counts = Object.values(ENV_CLASS).map(
    (envClass) => `${envClass} ${namesOfClass(envClass).length}`
  );
  return makeCheck(
    'schemaClassification',
    title,
    STATUS.PASS,
    `${facts.schemaNames.length} schema keys extracted, ${Object.keys(ENV_CLASSIFICATION).length} classified (${counts.join(', ')})`
  );
}

/** Compares the gate and required-name lists in this script with the API env source. */
function checkSourceDrift(repoRoot) {
  const title = 'Diagnostic matches the API env schema';
  const facts = readEnvSourceFacts(repoRoot);
  if (facts === null) {
    return makeCheck(
      'sourceDrift',
      title,
      STATUS.UNVERIFIED,
      `${ENV_CONSTANTS_PATH} is unreadable`
    );
  }
  const problems = [];
  const known = new Set([...ROLLOUT_GATES, ...NON_GATE_FLAGS]);
  for (const name of facts.flagNames) {
    if (!known.has(name)) problems.push(`schema flag ${name} is unknown to this diagnostic`);
  }
  for (const name of known) {
    if (!facts.flagNames.includes(name)) problems.push(`${name} is no longer a schema flag`);
  }
  if (!facts.defaultsToFalse) problems.push('ENV_FLAG no longer defaults to false');
  if (facts.togetherGroups.length === 0) problems.push('required-together groups were not found');
  if (facts.oauthProviders.join(',') !== 'google,facebook') {
    problems.push('OAuth provider list changed');
  }
  return problems.length === 0
    ? makeCheck(
        'sourceDrift',
        title,
        STATUS.PASS,
        `${facts.flagNames.length} schema flags, all default to false`
      )
    : makeCheck('sourceDrift', title, STATUS.FAIL, problems.join('; '));
}

/** Confirms the documented env template leaves every rollout gate commented out or false. */
function checkEnvExampleGates(repoRoot) {
  const title = 'Env template leaves every gate off';
  const text = readRepoFile(repoRoot, ENV_EXAMPLE_PATH);
  if (text === null) {
    return makeCheck(
      'envExampleGates',
      title,
      STATUS.UNVERIFIED,
      `${ENV_EXAMPLE_PATH} is unreadable`
    );
  }
  const active = parseEnvText(text).values;
  const documented = new Set([...text.matchAll(/^#?\s*([A-Z0-9_]+)=/gm)].map((match) => match[1]));
  const problems = [];
  for (const gate of ROLLOUT_GATES) {
    if (!documented.has(gate)) problems.push(`${gate} is not documented`);
    else if (Object.hasOwn(active, gate) && active[gate].trim() !== 'false') {
      problems.push(`${gate} is active and not false`);
    }
  }
  return problems.length === 0
    ? makeCheck(
        'envExampleGates',
        title,
        STATUS.PASS,
        `${ROLLOUT_GATES.length} gates documented, none on`
      )
    : makeCheck('envExampleGates', title, STATUS.FAIL, problems.join('; '));
}

/** Confirms the rollback and readiness evidence files are tracked in the printed commit. Tests are not run. */
function checkEvidenceFiles(gitEvidence) {
  const title = 'Rollback and readiness evidence files are tracked in HEAD';
  if (!gitEvidence.available) {
    return makeCheck('evidenceFiles', title, STATUS.UNVERIFIED, 'no commit to verify against');
  }
  const states = EVIDENCE_FILES.map((file) => [file, gitEvidence.fileStates?.[file]]);
  const unknown = states.filter(([, state]) => state === undefined).map(([file]) => file);
  const notTracked = states
    .filter(([, state]) => state === 'untracked' || state === 'absent')
    .map(([file, state]) => `${file} (${state})`);
  if (notTracked.length > 0) {
    return makeCheck(
      'evidenceFiles',
      title,
      STATUS.FAIL,
      `not tracked in commit ${gitEvidence.commit}: ${notTracked.join(', ')}`
    );
  }
  if (unknown.length > 0) {
    return makeCheck(
      'evidenceFiles',
      title,
      STATUS.UNVERIFIED,
      `no state for: ${unknown.join(', ')}`
    );
  }
  return makeCheck(
    'evidenceFiles',
    title,
    STATUS.PASS,
    `${EVIDENCE_FILES.length} files tracked in HEAD (existence in the commit only; their tests are not run here)`
  );
}

/** Confirms every file whose text this run reads is tracked in the printed commit and byte-identical to it. */
function checkReadFilesTracked(gitEvidence) {
  const title = 'Files read by this run are tracked in HEAD and identical to it';
  if (!gitEvidence.available) {
    return makeCheck('sourceFilesTracked', title, STATUS.UNVERIFIED, 'no commit to verify against');
  }
  const unknown = REPO_READ_FILES.filter((file) => gitEvidence.fileStates?.[file] === undefined);
  const differing = REPO_READ_FILES.filter(
    (file) =>
      gitEvidence.fileStates?.[file] !== undefined && gitEvidence.fileStates[file] !== 'match'
  ).map((file) => `${file} (${gitEvidence.fileStates[file]})`);
  if (differing.length > 0) {
    return makeCheck(
      'sourceFilesTracked',
      title,
      STATUS.FAIL,
      `not identical to commit ${gitEvidence.commit}: ${differing.join(', ')}`
    );
  }
  if (unknown.length > 0) {
    return makeCheck(
      'sourceFilesTracked',
      title,
      STATUS.UNVERIFIED,
      `no state for: ${unknown.join(', ')}`
    );
  }
  return makeCheck(
    'sourceFilesTracked',
    title,
    STATUS.PASS,
    `${REPO_READ_FILES.length} files tracked in ${gitEvidence.commit} and byte-identical`
  );
}

/** Confirms gates are read once at process start, so rolling a gate back needs a restart. */
function checkRollbackModel(repoRoot) {
  const title = 'Rollback model is documented and matches the code';
  const index = readRepoFile(repoRoot, API_INDEX_PATH);
  const releasing = readRepoFile(repoRoot, RELEASING_DOC_PATH);
  if (index === null || releasing === null) {
    return makeCheck(
      'rollbackModel',
      title,
      STATUS.UNVERIFIED,
      'API entry point or releasing guide is unreadable'
    );
  }
  const problems = [];
  if (!/^const env = parseEnv\(process\.env\);$/m.test(index)) {
    problems.push('API no longer parses its env once at start; gate rollback needs re-review');
  }
  if (!releasing.includes('republish the last known-good update')) {
    problems.push('client rollback guidance is missing from the releasing guide');
  }
  return problems.length === 0
    ? makeCheck(
        'rollbackModel',
        title,
        STATUS.PASS,
        'gates are read once at process start (gate rollback = set false and restart); OTA rollback is documented'
      )
    : makeCheck('rollbackModel', title, STATUS.FAIL, problems.join('; '));
}

/** Lists known unresolved items, and flags any whose documented marker or admission evidence changed. */
function checkOpenItems(repoRoot, gitEvidence) {
  const results = OPEN_ITEMS.map((item) => {
    const text = readRepoFile(repoRoot, item.file);
    if (text === null || !text.includes(item.marker)) {
      return makeCheck(
        `open:${item.id}`,
        item.summary,
        STATUS.UNVERIFIED,
        `documented marker not found in ${item.file}; the item changed and needs a fresh review`
      );
    }
    return makeCheck(`open:${item.id}`, item.summary, STATUS.OPEN, `documented in ${item.file}`);
  });
  const admissionTitle = 'Send admission-budget enforcement evidence';
  const consumers = gitEvidence.available
    ? findAdmissionReaders(repoRoot, gitEvidence.commit)
    : null;
  if (consumers === null) {
    results.push(
      makeCheck(
        'open:admissionBudgets',
        admissionTitle,
        STATUS.UNVERIFIED,
        `${API_SRC_PATH} could not be searched in the printed commit`
      )
    );
  } else {
    results.push(
      consumers.length === 0
        ? makeCheck(
            'open:admissionBudgets',
            admissionTitle,
            STATUS.OPEN,
            'no code in the printed commit outside the env module references INBOX_SEND_LIMIT_PER_*; the limits are parsed but unused'
          )
        : makeCheck(
            'open:admissionBudgets',
            admissionTitle,
            STATUS.UNVERIFIED,
            `code referencing INBOX_SEND_LIMIT_PER_* is present in the printed commit (${consumers.join(', ')}); runtime enforcement is UNVERIFIED because this check reads source text only and runs no Redis, database or test`
          )
    );
  }
  return results;
}

/** Reports names the turbo task environment does not list. This is a finding, not a verdict. */
function checkTurboEnvDrift(repoRoot) {
  const title = 'Turbo global env lists every schema flag';
  const text = readRepoFile(repoRoot, TURBO_PATH);
  if (text === null)
    return makeCheck('turboEnv', title, STATUS.UNVERIFIED, `${TURBO_PATH} is unreadable`);
  let listed;
  try {
    listed = new Set(JSON.parse(text).globalEnv ?? []);
  } catch {
    return makeCheck('turboEnv', title, STATUS.UNVERIFIED, `${TURBO_PATH} is not valid JSON`);
  }
  const missing = [...ROLLOUT_GATES, ...NON_GATE_FLAGS].filter((name) => !listed.has(name));
  return missing.length === 0
    ? makeCheck('turboEnv', title, STATUS.PASS, 'all schema flags are listed')
    : makeCheck(
        'turboEnv',
        title,
        STATUS.OPEN,
        `not in globalEnv: ${missing.join(', ')} (impact on turbo-run tasks not verified; file left unchanged)`
      );
}

/** Runs the repository-side checks against a repository root. */
export function runRepoChecks(repoRoot, gitEvidence = collectGitEvidence(repoRoot), options = {}) {
  const expectedPin = options.envConstantsSha256 ?? ENV_CONSTANTS_REVIEWED_SHA256;
  const pinCheck = checkEnvSourcePin(repoRoot, expectedPin);
  const commitTitle = 'Evidence is tied to one clean commit';
  let commitCheck;
  if (!gitEvidence.available) {
    commitCheck = makeCheck('commit', commitTitle, STATUS.UNVERIFIED, gitEvidence.reason);
  } else if (gitEvidence.trackedChanges === null) {
    commitCheck = makeCheck(
      'commit',
      commitTitle,
      STATUS.UNVERIFIED,
      `commit ${gitEvidence.commit} tree ${gitEvidence.tree}; cleanliness not checked because ${gitEvidence.statusSkipped}, and git status could run them`
    );
  } else if (gitEvidence.trackedChanges > 0) {
    commitCheck = makeCheck(
      'commit',
      commitTitle,
      STATUS.FAIL,
      `${gitEvidence.trackedChanges} tracked file(s) differ from commit ${gitEvidence.commit}`
    );
  } else {
    commitCheck = makeCheck(
      'commit',
      commitTitle,
      STATUS.PASS,
      `commit ${gitEvidence.commit} tree ${gitEvidence.tree}; ${gitEvidence.untracked} untracked file(s) not part of the commit`
    );
  }
  return [
    commitCheck,
    checkReadFilesTracked(gitEvidence),
    pinCheck,
    checkSchemaClassification(repoRoot, pinCheck.status === STATUS.PASS),
    checkSourceDrift(repoRoot),
    checkEnvExampleGates(repoRoot),
    checkEvidenceFiles(gitEvidence),
    checkRollbackModel(repoRoot),
    checkTurboEnvDrift(repoRoot),
    ...checkOpenItems(repoRoot, gitEvidence),
  ];
}

/** Checks the environment source is readable and unambiguous. */
function checkEnvSource(source, schemaNames = []) {
  const title = 'Env source is well formed';
  const problems = [];
  const known = new Set([...KNOWN_NAMES, ...schemaNames]);
  const relevant = source.duplicates.filter((name) => known.has(name));
  if (source.malformedLines.length > 0) {
    problems.push(`lines that are not NAME=value: ${source.malformedLines.join(', ')}`);
  }
  if (relevant.length > 0) problems.push(`names set more than once: ${relevant.join(', ')}`);
  return problems.length === 0
    ? makeCheck('envSource', title, STATUS.PASS, 'no malformed lines or repeated names')
    : makeCheck('envSource', title, STATUS.FAIL, problems.join('; '));
}

/** Checks required names are present, non-placeholder and shaped correctly, without printing any value. */
function checkRequiredConfig(values) {
  const title = 'Required config is present and plausible';
  const problems = [];
  for (const name of BASE_REQUIRED_NAMES) {
    const value = readValue(values, name);
    if (value === undefined) {
      problems.push(`${name} is missing`);
      continue;
    }
    if (/USER:PASSWORD@HOST/.test(value)) {
      problems.push(`${name} still holds the template placeholder`);
      continue;
    }
    const url = name === 'BETTER_AUTH_SECRET' ? null : parseUrlQuietly(value);
    if (name === 'BETTER_AUTH_SECRET' && value.length < 32) {
      problems.push(`${name} is shorter than 32 characters`);
    } else if (name === 'DATABASE_URL' && !(url && /^postgres(?:ql)?:$/.test(url.protocol))) {
      problems.push(`${name} is not a postgres URL`);
    } else if (name === 'REDIS_URL' && !(url && /^rediss?:$/.test(url.protocol))) {
      problems.push(`${name} is not a redis URL`);
    } else if (name === 'BETTER_AUTH_URL') {
      const isOrigin =
        url && /^https?:$/.test(url.protocol) && url.origin === value.replace(/\/$/, '');
      if (!isOrigin) problems.push(`${name} is not an http(s) origin`);
    }
  }
  return problems.length === 0
    ? makeCheck(
        'requiredConfig',
        title,
        STATUS.PASS,
        `${BASE_REQUIRED_NAMES.join(', ')} present (values not shown)`
      )
    : makeCheck('requiredConfig', title, STATUS.FAIL, problems.join('; '));
}

/** Checks every rollout gate is unset or false and lists each gate's state. */
function checkGatesOff(values) {
  const title = 'Every rollout gate is off';
  const open = [];
  const invalid = [];
  const states = ROLLOUT_GATES.map((gate) => {
    const value = readValue(values, gate);
    if (value === undefined) return `${gate}=off(default)`;
    if (value === 'false') return `${gate}=off`;
    if (value === 'true') {
      open.push(gate);
      return `${gate}=OPEN`;
    }
    invalid.push(gate);
    return `${gate}=INVALID`;
  });
  if (open.length > 0 || invalid.length > 0) {
    const parts = [];
    if (open.length > 0)
      parts.push(`open (activation is outside this diagnostic): ${open.join(', ')}`);
    if (invalid.length > 0)
      parts.push(`not true or false (startup would refuse): ${invalid.join(', ')}`);
    return makeCheck('gatesOff', title, STATUS.FAIL, parts.join('; '));
  }
  return makeCheck('gatesOff', title, STATUS.PASS, states.join(', '));
}

/** Mirrors the startup rules for names that only work together, and the web URL alias conflict. */
function checkPairedConfig(values, facts) {
  const title = 'Paired config is all-or-nothing';
  const groups = [
    ...(facts?.togetherGroups ?? []),
    ...(facts?.oauthProviders ?? ['google', 'facebook']).map((provider) => [
      `${provider.toUpperCase()}_CLIENT_ID`,
      `${provider.toUpperCase()}_CLIENT_SECRET`,
    ]),
    ['MAILEROO_SENDING_KEY', 'MAIL_FROM_EMAIL'],
  ];
  const problems = [];
  for (const group of groups) {
    const set = group.filter((name) => readValue(values, name) !== undefined);
    if (set.length > 0 && set.length < group.length) {
      problems.push(`set all of ${group.join(', ')} together`);
    }
  }
  const canonical = readValue(values, 'SELLERSET_WEB_URL');
  const legacy = readValue(values, 'SELLERDESK_WEB_URL');
  if (canonical && legacy && canonical !== legacy) {
    problems.push('SELLERSET_WEB_URL and SELLERDESK_WEB_URL differ');
  }
  return problems.length === 0
    ? makeCheck('pairedConfig', title, STATUS.PASS, 'no partly set groups')
    : makeCheck('pairedConfig', title, STATUS.FAIL, problems.join('; '));
}

/** Refuses a config that names any provider or provider-adjacent setting. */
function checkNoProvider(values) {
  const title = 'No provider configuration is present';
  const set = PROVIDER_NAMES.filter((name) => readValue(values, name) !== undefined);
  return set.length === 0
    ? makeCheck(
        'noProvider',
        title,
        STATUS.PASS,
        'no provider credential or secret-box names are set'
      )
    : makeCheck(
        'noProvider',
        title,
        STATUS.FAIL,
        `set (values not shown; this diagnostic only certifies a no-provider config): ${set.join(', ')}`
      );
}

/** Refuses production markers and flags non-loopback hosts unless the operator attests the deployment is synthetic. */
function checkNoProduction(values, declareSynthetic) {
  const title = 'Config makes no production claim';
  const production = ['APP_ENV', 'NODE_ENV'].filter(
    (name) => readValue(values, name)?.toLowerCase() === 'production'
  );
  if (production.length > 0) {
    return makeCheck('noProduction', title, STATUS.FAIL, `${production.join(', ')} is production`);
  }
  const remote = [];
  for (const name of HOST_CLASSIFIED_NAMES) {
    const value = readValue(values, name);
    if (value === undefined) continue;
    const entries = name === 'CORS_ORIGIN' ? value.split(',').map((item) => item.trim()) : [value];
    for (const entry of entries.filter(Boolean)) {
      const url = parseUrlQuietly(entry);
      if (!url || !isLoopbackHost(url.hostname)) {
        remote.push(name);
        break;
      }
    }
  }
  if (remote.length === 0) {
    return makeCheck(
      'noProduction',
      title,
      STATUS.PASS,
      'every configured URL host is loopback; no production marker'
    );
  }
  return declareSynthetic
    ? makeCheck(
        'noProduction',
        title,
        STATUS.PASS,
        `non-loopback hosts in ${remote.join(', ')}; operator attested synthetic (not verified by this script)`
      )
    : makeCheck(
        'noProduction',
        title,
        STATUS.UNVERIFIED,
        `non-loopback host in ${remote.join(', ')}; pass --declare-synthetic-deployment to attest it is synthetic`
      );
}

/** Fails closed when a schema key this diagnostic cannot classify is set in the config, naming it only. */
function checkUnclassifiedConfig(values, facts) {
  const title = 'No unclassified schema key is set in the config';
  if (facts === null || facts.schemaNames === null) {
    return makeCheck(
      'unclassifiedConfig',
      title,
      STATUS.UNVERIFIED,
      'the API env schema is unreadable'
    );
  }
  const { unclassified } = diffSchemaClassification(facts.schemaNames);
  const set = unclassified.filter((name) => readValue(values, name) !== undefined);
  return set.length === 0
    ? makeCheck('unclassifiedConfig', title, STATUS.PASS, 'no unclassified key is set')
    : makeCheck(
        'unclassifiedConfig',
        title,
        STATUS.UNVERIFIED,
        `set but unclassified (values not shown; classify them before trusting this run): ${set.join(', ')}`
      );
}

/** Runs the environment-side checks against parsed values. */
export function runConfigChecks(source, { repoRoot, declareSynthetic = false } = {}) {
  const facts = repoRoot ? readEnvSourceFacts(repoRoot) : null;
  return [
    checkEnvSource(source, facts?.schemaNames ?? []),
    checkRequiredConfig(source.values),
    checkGatesOff(source.values),
    checkPairedConfig(source.values, facts),
    checkNoProvider(source.values),
    checkUnclassifiedConfig(source.values, facts),
    checkNoProduction(source.values, declareSynthetic),
  ];
}

/** Runs every check and returns the report. The verdict is blocked unless no check failed or is unverified. */
export function runReleaseReadiness({
  repoRoot = SCRIPT_ROOT,
  source,
  sourceLabel,
  declareSynthetic = false,
  gitEvidence,
  envConstantsSha256,
}) {
  const git = gitEvidence ?? collectGitEvidence(repoRoot);
  const checks = [
    ...runRepoChecks(repoRoot, git, { envConstantsSha256 }),
    ...runConfigChecks(source, { repoRoot, declareSynthetic }),
  ];
  const blocking = checks.filter(
    (check) => check.status === STATUS.FAIL || check.status === STATUS.UNVERIFIED
  );
  return {
    scope: 'synthetic-local-only',
    sourceLabel,
    git: git.available
      ? { commit: git.commit, tree: git.tree, trackedChanges: git.trackedChanges }
      : null,
    verdict: blocking.length === 0 ? 'checklist-passed' : 'blocked',
    checks,
  };
}

const CLAIMS = [
  'Scope: offline. No network, database, Redis, provider, cloud or deployment access. Nothing is written or changed.',
  'Claims: this does NOT certify production readiness or provider readiness, and it does not enable any gate.',
  'A passing run means only that this config names no provider, leaves every gate off, and the repo evidence is present.',
];

/** Renders the report as plain text. Only names, counts and verdicts appear; never a config value. */
export function formatReport(report) {
  const lines = [
    'SellerSet release-readiness diagnostic (synthetic / no-provider only)',
    ...CLAIMS,
    '',
  ];
  lines.push(`Config source: ${report.sourceLabel}`);
  lines.push('');
  for (const check of report.checks) {
    lines.push(`[${check.status}] ${check.title}`);
    lines.push(`    ${check.detail}`);
  }
  lines.push('');
  const open = report.checks.filter((check) => check.status === STATUS.OPEN);
  lines.push(`Open items this run does not resolve: ${open.length}`);
  lines.push(
    report.verdict === 'checklist-passed'
      ? 'Verdict: CHECKLIST PASSED for a synthetic, no-provider, all-gates-off configuration. Not production-ready.'
      : 'Verdict: BLOCKED. Fix every FAIL and UNVERIFIED line, then rerun.'
  );
  return `${lines.join('\n')}\n`;
}

const USAGE = `Usage: node scripts/releaseReadiness.mjs (--env-file <path> | --process-env) [options]

  --env-file <path>              read NAME=value lines from a file (only known names are examined)
  --process-env                  read only the known names from the process environment
  --declare-synthetic-deployment attest that non-loopback hosts are a synthetic deployment
  --repo-root <path>             repository to check (default: this repository)
  --json                         print the report as JSON
  --help                         print this help

Exit codes: 0 checklist passed, 1 blocked, 2 usage or read error.
`;

/** Parses command-line arguments into options, or returns an error message that does not echo values. */
export function parseArgs(argv) {
  const options = { json: false, declareSynthetic: false, processEnv: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--process-env') options.processEnv = true;
    else if (arg === '--declare-synthetic-deployment') options.declareSynthetic = true;
    else if (arg === '--help') options.help = true;
    else if (arg === '--env-file' || arg === '--repo-root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) return { error: `${arg} needs a value` };
      options[arg === '--env-file' ? 'envFile' : 'repoRoot'] = value;
      index += 1;
    } else return { error: 'unknown argument' };
  }
  if (options.help) return { options };
  if (options.envFile !== undefined && options.processEnv) {
    return { error: 'choose one of --env-file or --process-env' };
  }
  if (options.envFile === undefined && !options.processEnv) {
    return { error: 'choose an env source: --env-file <path> or --process-env' };
  }
  return { options };
}

/** Runs the command line and returns the exit code. Output goes through the supplied writers. */
export function main(argv, { stdout, stderr, processEnv, envConstantsSha256 }) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    stderr(`${parsed.error}\n\n${USAGE}`);
    return 2;
  }
  const { options } = parsed;
  if (options.help) {
    stdout(USAGE);
    return 0;
  }
  let source;
  let sourceLabel;
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : SCRIPT_ROOT;
  if (options.processEnv) {
    const schemaNames = readEnvSourceFacts(repoRoot)?.schemaNames ?? [];
    source = readProcessEnvNames(processEnv, schemaNames);
    sourceLabel = 'process environment (known and schema names only)';
  } else {
    let text;
    try {
      text = readFileSync(options.envFile, 'utf8');
    } catch {
      stderr('could not read the env file\n');
      return 2;
    }
    source = parseEnvText(text);
    sourceLabel = `env file ${path.basename(options.envFile)}`;
  }
  const report = runReleaseReadiness({
    repoRoot,
    source,
    sourceLabel,
    declareSynthetic: options.declareSynthetic,
    envConstantsSha256,
  });
  stdout(options.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
  return report.verdict === 'checklist-passed' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    processEnv: process.env,
  });
}
