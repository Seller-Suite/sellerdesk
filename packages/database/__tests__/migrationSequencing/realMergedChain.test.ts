import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import { candidateRecordFromFolder, readCandidateManifest } from '../utils/candidateManifest';
import { MERGED_CHAIN_FILE, mergedChainFromFolder, readMergedChain } from '../utils/mergedChain';
import {
  buildOverlayFolder,
  definedObjectsInFolder,
  findingCodes,
  findObjectCollisions,
  harnessSetting,
  removeTempDir,
  sha256OfFile,
  validateMigrationFolder,
} from '../utils/migrationSequencing';

/**
 * The actual merged chain, read from an exact main commit. It runs only when MIGRATION_SEQUENCING_ARCHIVES names a
 * directory laid out as `<key>/packages/database/drizzle` that includes `mergedMain` (the main commit below) and
 * the candidate keys from candidates.json. Otherwise it is skipped; the committed-data tests still run. Nothing here
 * applies a migration, touches a database or writes into the archives.
 *
 * To rewrite mergedChain.json from the archives, also set MIGRATION_SEQUENCING_UPDATE_MANIFEST=1.
 */
const ARCHIVES = harnessSetting('MIGRATION_SEQUENCING_ARCHIVES');
const UPDATE_MANIFEST = harnessSetting('MIGRATION_SEQUENCING_UPDATE_MANIFEST') === '1';

const MERGED_MAIN_COMMIT = '94810b1bb06842c1704079b1b91336b4427f696f';

const SOURCES = [
  {
    idx: 23,
    mergeCommit: 'ece1a1c623c927150c3906761a630d9bec55a7ed',
    candidateKey: 'assignment',
  },
  {
    idx: 24,
    mergeCommit: '388a2125aec8eabca3da97f93a3393acf5ff7d43',
    candidateKey: 'whatsapp',
  },
];

/** Returns the extracted drizzle folder for an archive key. */
function archiveFolder(key: string): string {
  return path.join(ARCHIVES as string, key, 'packages', 'database', 'drizzle');
}

const describeIfArchives = ARCHIVES ? describe : describe.skip;

describeIfArchives('the actual merged chain at main, and the candidates still unmerged', () => {
  const merged = () => archiveFolder('mergedMain');
  const tempFolders: string[] = [];
  afterAll(() => {
    for (const folder of tempFolders) removeTempDir(path.dirname(folder));
  });

  beforeAll(() => {
    if (UPDATE_MANIFEST) {
      writeFileSync(
        MERGED_CHAIN_FILE,
        `${JSON.stringify(mergedChainFromFolder(merged(), MERGED_MAIN_COMMIT, SOURCES), null, 2)}\n`
      );
    }
  });

  it('matches the committed merged-chain record, so the record was derived from this exact main', () => {
    expect(readMergedChain()).toEqual(mergedChainFromFolder(merged(), MERGED_MAIN_COMMIT, SOURCES));
  });

  it('is one coherent chain through the merged head, as the Drizzle reader sees it', () => {
    expect(validateMigrationFolder(merged())).toEqual([]);
    const head = readMergedChain().head;
    expect(readMigrationFiles({ migrationsFolder: merged() })).toHaveLength(head.idx + 1);
  });

  it('merged each approved migration with SQL byte-identical to its staged candidate', () => {
    for (const migration of readMergedChain().merged) {
      const candidateFolder = archiveFolder(migration.candidateKey);
      const candidate = candidateRecordFromFolder(candidateFolder, {
        key: migration.candidateKey,
        label: '',
        approval: 'approved',
        sourceCommit: '',
      });
      const mergedSql = path.join(merged(), `${migration.journalEntry.tag}.sql`);
      expect(readFileSync(mergedSql)).toEqual(
        readFileSync(path.join(candidateFolder, `${candidate.journalEntry.tag}.sql`))
      );
      expect(sha256OfFile(mergedSql)).toBe(candidate.sqlSha256);
    }
  });

  const unmerged = readCandidateManifest().candidates.filter(
    (candidate) => !SOURCES.some((source) => source.candidateKey === candidate.key)
  );

  it.each(unmerged.map((candidate) => [candidate.key]))(
    '%s overlaid as claimed on the actual merged chain fails on idx and snapshot parent',
    (key) => {
      const folder = archiveFolder(key as string);
      const candidate = candidateRecordFromFolder(folder, {
        key: key as string,
        label: '',
        approval: 'unapproved',
        sourceCommit: '',
      });
      const result = buildOverlayFolder(merged(), [
        {
          entry: candidate.journalEntry,
          sqlText: readFileSync(path.join(folder, `${candidate.journalEntry.tag}.sql`), 'utf8'),
          snapshotText: readFileSync(
            path.join(
              folder,
              'meta',
              `${String(candidate.journalEntry.idx).padStart(4, '0')}_snapshot.json`
            ),
            'utf8'
          ),
        },
      ]);
      tempFolders.push(result.folder);
      const chain = readMergedChain();
      expect(findingCodes(validateMigrationFolder(result.folder))).toEqual(
        expect.arrayContaining(['DUPLICATE_IDX', 'IDX_NOT_SEQUENTIAL'])
      );
      expect(candidate.snapshot.prevId).not.toBe(chain.head.snapshotId);
      expect(candidate.journalEntry.idx).toBeLessThanOrEqual(chain.head.idx);
      expect(
        findingCodes(validateMigrationFolder(result.folder)).includes('WHEN_NOT_INCREASING')
      ).toBe(candidate.journalEntry.when <= chain.head.when);
    }
  );

  it('finds no unmerged candidate name already defined by the actual merged chain', () => {
    const existing = definedObjectsInFolder(merged());
    for (const candidate of unmerged) {
      expect(findObjectCollisions({ main: existing, [candidate.key]: candidate.objects })).toEqual(
        []
      );
    }
  });
});
