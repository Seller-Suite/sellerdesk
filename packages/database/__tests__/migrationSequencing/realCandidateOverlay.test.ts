import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import {
  CANDIDATE_MANIFEST_FILE,
  candidateRecordFromFolder,
  existingObjectsOf,
  mainRecordFromFolder,
  readCandidateManifest,
  type CandidateManifest,
  type CandidateRecord,
} from '../utils/candidateManifest';
import {
  buildOverlayFolder,
  findingCodes,
  findObjectCollisions,
  harnessSetting,
  removeTempDir,
  validateMigrationFolder,
} from '../utils/migrationSequencing';

/**
 * Real-candidate comparison. It reads `git archive` extractions of exact commits, so it runs only when
 * MIGRATION_SEQUENCING_ARCHIVES names a directory laid out as `<key>/packages/database/drizzle`. Without it the
 * suite is skipped; the committed manifest tests in candidateManifest.test.ts still run. Nothing here applies a
 * migration, touches a database or writes into the archives.
 *
 * To rewrite the committed manifest from the archives, also set MIGRATION_SEQUENCING_UPDATE_MANIFEST=1.
 */
const ARCHIVES = harnessSetting('MIGRATION_SEQUENCING_ARCHIVES');
const UPDATE_MANIFEST = harnessSetting('MIGRATION_SEQUENCING_UPDATE_MANIFEST') === '1';

const MAIN_COMMIT = '7450519c5707d417a832a4193c3e5fa8484d682a';

const IDENTITIES: Pick<CandidateRecord, 'key' | 'label' | 'approval' | 'sourceCommit'>[] = [
  {
    key: 'assignment',
    label: 'Inbox conversation assignment revision',
    approval: 'approved',
    sourceCommit: '6d7f4a23381abe2abfadd0fdcf138ef029e2878e',
  },
  {
    key: 'customer',
    label: 'Named customer create requests',
    approval: 'unapproved',
    sourceCommit: 'cbd996ab1176ced72a9a9f0c6d698fa6869ece2d',
  },
  {
    key: 'variant',
    label: 'Existing variant update requests',
    approval: 'unapproved',
    sourceCommit: 'd021f3c62ed91e5eb75cc0c793faed2a0701b092',
  },
  {
    key: 'invoices',
    label: 'Invoices and invoice counters',
    approval: 'unapproved',
    sourceCommit: '46ca4590809773731fd3e30ffb89add143d8b5ed',
  },
  {
    key: 'whatsapp',
    label: 'WhatsApp connect attempt actor user',
    approval: 'unapproved',
    sourceCommit: 'bb48dc9db353322e20e68ce0e918c4d95e7fc523',
  },
];

const UNAVAILABLE = [
  {
    key: 'recovery',
    reason:
      'No ref on this repository carries a recovery migration above 0022, so there is nothing to read.',
  },
  {
    key: 'invitations',
    reason:
      'No ref on this repository carries an invitation migration above 0022, so there is nothing to read.',
  },
];

/** Returns the extracted drizzle folder for an archive key. */
function archiveFolder(key: string): string {
  return path.join(ARCHIVES as string, key, 'packages', 'database', 'drizzle');
}

/** Rebuilds the whole manifest from the archives. */
function manifestFromArchives(): CandidateManifest {
  return {
    main: mainRecordFromFolder(archiveFolder('main'), MAIN_COMMIT),
    candidates: IDENTITIES.map((identity) =>
      candidateRecordFromFolder(archiveFolder(identity.key), identity)
    ),
    unavailable: UNAVAILABLE,
  };
}

const describeIfArchives = ARCHIVES ? describe : describe.skip;

describeIfArchives('real staged candidates overlaid on the approved assignment migration', () => {
  const tempFolders: string[] = [];
  const track = (folder: string) => {
    tempFolders.push(path.dirname(folder));
    return folder;
  };

  beforeAll(() => {
    if (UPDATE_MANIFEST) {
      writeFileSync(
        CANDIDATE_MANIFEST_FILE,
        `${JSON.stringify(manifestFromArchives(), null, 2)}\n`
      );
    }
  });
  afterAll(() => {
    for (const folder of tempFolders) removeTempDir(folder);
  });

  it('matches the committed manifest, so the manifest was derived from these exact artifacts', () => {
    expect(readCandidateManifest()).toEqual(manifestFromArchives());
  });

  it('keeps the archived main at journal idx 22 with no later migration', () => {
    const main = manifestFromArchives().main;
    expect(main.journalHeadIdx).toBe(22);
    expect(validateMigrationFolder(archiveFolder('main'))).toEqual([]);
  });

  it('validates the approved assignment folder (idx 0 to 23) as one coherent chain', () => {
    const folder = archiveFolder('assignment');
    expect(validateMigrationFolder(folder)).toEqual([]);
    const files = readMigrationFiles({ migrationsFolder: folder });
    expect(files).toHaveLength(24);
    const whens = files.map((file) => file.folderMillis);
    expect([...whens].sort((a, b) => a - b)).toEqual(whens);
  });

  const claimants = IDENTITIES.filter((identity) => identity.approval !== 'approved');
  const approved = IDENTITIES.find(
    (identity) => identity.approval === 'approved'
  ) as (typeof IDENTITIES)[number];

  it.each(claimants.map((claimant) => [claimant.key]))(
    '%s overlaid as claimed on the approved assignment folder fails on index, parent and file name',
    (key) => {
      const assignment = candidateRecordFromFolder(archiveFolder('assignment'), approved);
      const candidate = candidateRecordFromFolder(
        archiveFolder(key as string),
        IDENTITIES.find((identity) => identity.key === key) as (typeof IDENTITIES)[number]
      );
      const folder = archiveFolder(key as string);
      const result = buildOverlayFolder(archiveFolder('assignment'), [
        {
          entry: candidate.journalEntry,
          sqlText: readFileSync(path.join(folder, `${candidate.journalEntry.tag}.sql`), 'utf8'),
          snapshotText: readFileSync(path.join(folder, 'meta', '0023_snapshot.json'), 'utf8'),
        },
      ]);
      track(result.folder);

      const codes = findingCodes(validateMigrationFolder(result.folder));
      expect(codes).toEqual(expect.arrayContaining(['DUPLICATE_IDX', 'IDX_NOT_SEQUENTIAL']));
      expect(codes.includes('WHEN_NOT_INCREASING')).toBe(
        candidate.journalEntry.when <= assignment.journalEntry.when
      );
      expect(result.snapshotFileCollisions).toEqual(['0023_snapshot.json']);
      expect(candidate.snapshot.prevId).not.toBe(assignment.snapshot.id);
      expect(candidate.snapshot.prevId).toBe(manifestFromArchives().main.snapshotHeadId);
    }
  );

  it('finds no table, index, key, function, trigger or column name shared between candidates', () => {
    const owners = Object.fromEntries(
      manifestFromArchives().candidates.map((candidate) => [candidate.key, candidate.objects])
    );
    expect(findObjectCollisions(owners)).toEqual([]);
  });

  it('finds no candidate definition that already exists in main at 0022', () => {
    const existing = existingObjectsOf(archiveFolder('main'));
    for (const candidate of manifestFromArchives().candidates) {
      expect(findObjectCollisions({ main: existing, [candidate.key]: candidate.objects })).toEqual(
        []
      );
    }
  });
});
