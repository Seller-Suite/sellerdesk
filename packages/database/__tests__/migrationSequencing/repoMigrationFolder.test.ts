import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import { readCandidateManifest } from '../utils/candidateManifest';
import { readRepositoryChain } from '../utils/mergedChain';
import {
  ceilingFindings,
  definedObjectsInFolder,
  findObjectCollisions,
  gitBlobIdOfFile,
  padIdx,
  readJournal,
  readSnapshotLink,
  REPO_MIGRATIONS_FOLDER,
  sha256OfFile,
  USES_ALTERNATE_FOLDER,
  validateMigrationFolder,
} from '../utils/migrationSequencing';

/**
 * Static checks of the repository's actual Drizzle folder. They only read it. Above 0022 the real folder must hold
 * exactly the migrations recorded in the historical merged chain and reviewed repository additions: one missing or
 * extra fails. Only a run that explicitly sets MIGRATION_SEQUENCING_FOLDER may use an older folder that stops
 * short of the recorded head. A later migration therefore needs a deliberate update of that record; the
 * harness never infers an approval.
 */
describe('the repository migration folder', () => {
  const manifest = readCandidateManifest();
  const mergedChain = readRepositoryChain();
  const journal = readJournal(REPO_MIGRATIONS_FOLDER);

  it('is a coherent chain: sequential idx and tags, rising when, linked snapshots, no orphans', () => {
    expect(validateMigrationFolder(REPO_MIGRATIONS_FOLDER)).toEqual([]);
  });

  it('keeps the main head recorded in the manifest as journal entry 22 and its snapshot', () => {
    const head = journal.entries[manifest.main.journalHeadIdx];
    expect(head?.tag).toBe(manifest.main.journalHeadTag);
    expect(head?.when).toBe(manifest.main.journalHeadWhen);
    expect(readSnapshotLink(REPO_MIGRATIONS_FOLDER, manifest.main.journalHeadIdx)?.id).toBe(
      manifest.main.snapshotHeadId
    );
  });

  it('holds exactly the recorded repository chain above 0022: none missing, none extra, each exact', () => {
    // Only an explicitly chosen alternate folder may stop short of the recorded head.
    expect(
      ceilingFindings(
        journal.entries,
        mergedChain.migrations,
        manifest.main.journalHeadIdx,
        USES_ALTERNATE_FOLDER
      )
    ).toEqual([]);
    const above = journal.entries.filter((entry) => entry.idx > manifest.main.journalHeadIdx);
    if (!USES_ALTERNATE_FOLDER) expect(above).toHaveLength(mergedChain.migrations.length);
    above.forEach((entry, position) => {
      const expected = mergedChain.migrations[position];
      expect(sha256OfFile(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`))).toBe(
        expected?.sqlSha256
      );
      expect(readSnapshotLink(REPO_MIGRATIONS_FOLDER, entry.idx)).toEqual(expected?.snapshot);
      expect(gitBlobIdOfFile(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`))).toBe(
        expected?.sqlGitBlob
      );
      expect(
        gitBlobIdOfFile(
          path.join(REPO_MIGRATIONS_FOLDER, 'meta', `${padIdx(entry.idx)}_snapshot.json`)
        )
      ).toBe(expected?.snapshotGitBlob);
    });
  });

  // Candidates that have not merged. candidates.json is the pre-merge record, so merged keys are read from mergedChain.json.
  const unmerged = manifest.candidates.filter(
    (candidate) => !mergedChain.migrations.some((item) => item.candidateKey === candidate.key)
  );

  it('contains no unmerged candidate, whatever number or tag it was merged under', () => {
    const hashes = new Set(
      journal.entries.map((entry) =>
        sha256OfFile(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`))
      )
    );
    const tags = new Set(journal.entries.map((entry) => entry.tag));
    for (const candidate of unmerged) {
      expect(hashes.has(candidate.sqlSha256)).toBe(false);
      expect(tags.has(candidate.journalEntry.tag)).toBe(false);
    }
  });

  it('is read by the Drizzle migrator reader exactly as the journal says', () => {
    const files = readMigrationFiles({ migrationsFolder: REPO_MIGRATIONS_FOLDER });
    expect(files.map((file) => file.folderMillis)).toEqual(
      journal.entries.map((entry) => entry.when)
    );
    const hashes = files.map((file) => file.hash);
    expect(new Set(hashes).size).toBe(hashes.length);
    journal.entries.forEach((entry, position) => {
      const sqlText = readFileSync(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`), 'utf8');
      expect(files[position]?.hash).toBe(createHash('sha256').update(sqlText).digest('hex'));
    });
  });

  it('does not already define any name an unmerged candidate would add, across the whole real folder', () => {
    const existing = definedObjectsInFolder(REPO_MIGRATIONS_FOLDER);
    for (const candidate of unmerged) {
      expect(findObjectCollisions({ main: existing, [candidate.key]: candidate.objects })).toEqual(
        []
      );
    }
  });
});
