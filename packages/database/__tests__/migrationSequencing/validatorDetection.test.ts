import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import {
  SYNTHETIC_COLLISION_SQL,
  syntheticScenarios,
  validSyntheticChain,
  writeSyntheticFolder,
} from '../fixtures/migrationSequencing/syntheticFolders';
import {
  buildOverlayFolder,
  ceilingFindings,
  extractDefinedObjects,
  findingCodes,
  findObjectCollisions,
  padIdx,
  readJournal,
  removeTempDir,
  REPO_MIGRATIONS_FOLDER,
  simulateDeployments,
  validateMigrationFolder,
  wouldMigratorApply,
  type JournalEntry,
} from '../utils/migrationSequencing';

/**
 * Proves the harness detects what it claims to detect, using synthetic folders that carry one deliberate fault
 * each. If a check stops firing, the matching scenario fails. Nothing here is a real or proposed migration.
 */
const createdFolders: string[] = [];

afterAll(() => {
  for (const folder of createdFolders) removeTempDir(path.dirname(folder));
});

/** Writes a synthetic folder and remembers it for cleanup. */
function synthetic(migrations: Parameters<typeof writeSyntheticFolder>[0]): string {
  const folder = writeSyntheticFolder(migrations);
  createdFolders.push(folder);
  return folder;
}

describe('migration folder validator', () => {
  for (const [name, scenario] of Object.entries(syntheticScenarios())) {
    it(`scenario ${name} reports exactly [${scenario.expectedCodes.join(', ')}]`, () => {
      expect(findingCodes(validateMigrationFolder(synthetic(scenario.migrations)))).toEqual(
        [...scenario.expectedCodes].sort()
      );
    });
  }

  it('reports an SQL file and a snapshot file that the journal does not list', () => {
    const folder = synthetic(validSyntheticChain(2));
    writeFileSync(path.join(folder, '0007_unlisted.sql'), 'SELECT 1;');
    writeFileSync(path.join(folder, 'meta', '0007_snapshot.json'), '{}');
    expect(findingCodes(validateMigrationFolder(folder))).toEqual([
      'SNAPSHOT_ORPHAN',
      'SQL_ORPHAN',
    ]);
  });
});

describe('object collision finder', () => {
  for (const [kind, [first, second]] of Object.entries(SYNTHETIC_COLLISION_SQL)) {
    it(`sees a clashing ${kind} and names both owners`, () => {
      const collisions = findObjectCollisions({
        first: extractDefinedObjects(first),
        second: extractDefinedObjects(second),
      });
      const clash = collisions.find((collision) => collision.name.endsWith('synthetic_clash'));
      expect(clash?.owners).toEqual(['first', 'second']);
    });
  }

  it('marks table, index, key, function and column clashes strict, and a trigger clash not strict', () => {
    const strictOf = (kind: keyof typeof SYNTHETIC_COLLISION_SQL) => {
      const [first, second] = SYNTHETIC_COLLISION_SQL[kind];
      return findObjectCollisions({
        first: extractDefinedObjects(first),
        second: extractDefinedObjects(second),
      }).map((collision) => collision.strict);
    };
    for (const kind of [
      'table',
      'index',
      'tableAgainstIndex',
      'primaryKeyAgainstIndex',
      'uniqueConstraint',
      'function',
      'column',
    ] as const) {
      expect(strictOf(kind)).toContain(true);
    }
    expect(strictOf('trigger')).toEqual([false]);
  });

  it('reports nothing when the names differ or one owner defines a name twice', () => {
    const one = extractDefinedObjects(
      'CREATE TABLE "a" ("id" uuid);\nCREATE TABLE "a" ("id" uuid);'
    );
    const two = extractDefinedObjects('CREATE TABLE "b" ("id" uuid);');
    expect(findObjectCollisions({ one, two })).toEqual([]);
  });
});

describe('out-of-order application', () => {
  const entry = (tag: string, when: number, idx: number): JournalEntry => ({
    idx,
    version: '7',
    when,
    tag,
    breakpoints: true,
  });

  it('applies only entries above the newest recorded when, as the Drizzle migrator does', () => {
    expect(wouldMigratorApply(null, 1)).toBe(true);
    expect(wouldMigratorApply(100, 101)).toBe(true);
    expect(wouldMigratorApply(100, 100)).toBe(false);
    expect(wouldMigratorApply(100, 99)).toBe(false);
  });

  it('skips a later-shipped entry whose when is not above the head, and keeps skipping it', () => {
    const first = entry('0000_first', 200, 0);
    const late = entry('0001_late', 150, 1);
    const next = entry('0002_next', 300, 2);
    const steps = simulateDeployments([[first], [first, late], [first, late, next]]);
    expect(steps.map((step) => step.applied)).toEqual([['0000_first'], [], ['0002_next']]);
    expect(steps.map((step) => step.skipped)).toEqual([[], ['0001_late'], ['0001_late']]);
  });

  it('applies everything in a single first deployment, whatever order the whens are in', () => {
    const steps = simulateDeployments([
      [entry('0000_a', 300, 0), entry('0001_b', 100, 1), entry('0002_c', 200, 2)],
    ]);
    expect(steps[0]?.skipped).toEqual([]);
  });
});

describe('overlay of a synthetic probe on the real folder, cut at 0022', () => {
  /** A made-up probe migration appended to the real 0000 to 0022 chain, so the real chain is the base. */
  function probe(idx: number, when: number, prevId: string, id: string) {
    return {
      entry: { idx, version: '7', when, tag: `${padIdx(idx)}_synthetic_probe`, breakpoints: true },
      sqlText: 'CREATE TABLE "synthetic_probe" ("id" uuid PRIMARY KEY NOT NULL);',
      snapshotText: JSON.stringify({ id, prevId, version: '7', dialect: 'postgresql', tables: {} }),
    };
  }
  const head = readJournal(REPO_MIGRATIONS_FOLDER).entries[22] as JournalEntry;
  const headSnapshotId = (
    JSON.parse(
      readFileSync(path.join(REPO_MIGRATIONS_FOLDER, 'meta', '0022_snapshot.json'), 'utf8')
    ) as { id: string }
  ).id;

  it('is clean when the probe follows the head with a later when and a linked snapshot', () => {
    const { folder } = buildOverlayFolder(
      REPO_MIGRATIONS_FOLDER,
      [probe(23, head.when + 1, headSnapshotId, 'abababab-0000-4000-8000-abababababab')],
      22
    );
    createdFolders.push(folder);
    expect(validateMigrationFolder(folder)).toEqual([]);
    expect(readMigrationFiles({ migrationsFolder: folder })).toHaveLength(24);
  });

  it('flags a probe that repeats idx 22 with a when equal to the head and a different parent', () => {
    const { folder, snapshotFileCollisions } = buildOverlayFolder(
      REPO_MIGRATIONS_FOLDER,
      [
        probe(
          22,
          head.when,
          'cdcdcdcd-0000-4000-8000-cdcdcdcdcdcd',
          'efefefef-0000-4000-8000-efefefefefef'
        ),
      ],
      22
    );
    createdFolders.push(folder);
    expect(findingCodes(validateMigrationFolder(folder))).toEqual(
      expect.arrayContaining(['DUPLICATE_IDX', 'IDX_NOT_SEQUENTIAL', 'WHEN_NOT_INCREASING'])
    );
    expect(snapshotFileCollisions).toEqual(['0022_snapshot.json']);
  });

  it('leaves the real folder untouched', () => {
    expect(
      readJournal(REPO_MIGRATIONS_FOLDER).entries.filter((entry) => entry.tag.includes('synthetic'))
    ).toEqual([]);
  });
});

describe('ceiling against the recorded merged chain', () => {
  const entry = (idx: number): JournalEntry => ({
    idx,
    version: '7',
    when: 1000 + idx,
    tag: `${padIdx(idx)}_synthetic_recorded`,
    breakpoints: true,
  });
  const recorded = [{ journalEntry: entry(23) }, { journalEntry: entry(24) }];
  const upTo = (last: number) => Array.from({ length: last + 1 }, (_, idx) => entry(idx));

  it('accepts the journal that holds exactly the recorded entries', () => {
    expect(ceilingFindings(upTo(24), recorded, 22, false)).toEqual([]);
  });

  it('fails a journal missing the recorded head unless an alternate folder is explicitly allowed', () => {
    expect(ceilingFindings(upTo(23), recorded, 22, false)).toEqual([
      'journal is missing 1 recorded migration(s)',
    ]);
    expect(ceilingFindings(upTo(22), recorded, 22, false)).toEqual([
      'journal is missing 2 recorded migration(s)',
    ]);
    expect(ceilingFindings(upTo(23), recorded, 22, true)).toEqual([]);
    expect(ceilingFindings(upTo(22), recorded, 22, true)).toEqual([]);
  });

  it('fails an entry the record lacks, even for an alternate folder', () => {
    for (const allow of [false, true]) {
      expect(ceilingFindings(upTo(25), recorded, 22, allow)).toEqual([
        'journal holds 1 entry above the recorded head that the record lacks',
      ]);
    }
  });

  it('fails an entry that differs from the record', () => {
    const altered = upTo(24).map((item) =>
      item.idx === 24 ? { ...item, when: item.when + 1 } : item
    );
    expect(ceilingFindings(altered, recorded, 22, false)).toEqual([
      'entry at position 1 differs from the record: 0024_synthetic_recorded',
    ]);
  });
});
