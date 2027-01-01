import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';

import { readCandidateManifest } from '../utils/candidateManifest';
import { readRepositoryChain } from '../utils/mergedChain';
import {
  copyFolderUpTo,
  gitBlobIdOfFile,
  padIdx,
  readJournal,
  readSnapshotLink,
  removeTempDir,
  REPO_MIGRATIONS_FOLDER,
  sha256OfFile,
  simulateDeployments,
  USES_ALTERNATE_FOLDER,
  validateMigrationFolder,
} from '../utils/migrationSequencing';

/**
 * The recorded repository chain above 0022, checked against the repository's real Drizzle folder: what each legacy
 * cutoff looks like, whether a database at a cutoff would pick up every later migration, and what happens to the
 * staged candidates that have not merged. Database-free. It numbers nothing: every position here is read from the
 * real journal or from the historical chain and reviewed additions, and "next" is always the real head plus one.
 */
const manifest = readCandidateManifest();
const chain = readRepositoryChain();
const journal = readJournal(REPO_MIGRATIONS_FOLDER);
// Only an explicitly chosen older folder (MIGRATION_SEQUENCING_FOLDER) may skip these. The real folder never does.
const describeActualChain =
  USES_ALTERNATE_FOLDER && journal.entries.length <= chain.head.idx ? describe.skip : describe;

describeActualChain('the actual migration chain above 0022', () => {
  const baseIdx = manifest.main.journalHeadIdx;

  it('holds the recorded head: the journal has exactly the recorded entries, none missing', () => {
    expect(journal.entries).toHaveLength(chain.head.idx + 1);
    expect(journal.entries.at(-1)).toEqual(chain.migrations.at(-1)?.journalEntry);
  });

  it('records migrations that follow 0022 contiguously, with rising when and a linked snapshot chain', () => {
    expect(chain.migrations.map((item) => item.journalEntry.idx)).toEqual(
      chain.migrations.map((_, position) => baseIdx + 1 + position)
    );
    let previousWhen = manifest.main.journalHeadWhen;
    let previousSnapshotId = manifest.main.snapshotHeadId;
    for (const item of chain.migrations) {
      expect(item.journalEntry.when).toBeGreaterThan(previousWhen);
      expect(item.snapshot.prevId).toBe(previousSnapshotId);
      previousWhen = item.journalEntry.when;
      previousSnapshotId = item.snapshot.id;
    }
    expect(chain.head).toEqual({
      idx: chain.migrations.at(-1)?.journalEntry.idx,
      tag: chain.migrations.at(-1)?.journalEntry.tag,
      when: previousWhen,
      snapshotId: previousSnapshotId,
    });
  });

  it('merged each migration with the SQL of its staged candidate, renumbered but not changed', () => {
    for (const item of chain.historical.merged) {
      const candidate = manifest.candidates.find((c) => c.key === item.candidateKey);
      expect(candidate?.sqlSha256).toBe(item.sqlSha256);
      expect(candidate?.sqlGitBlob).toBe(item.sqlGitBlob);
      const nameOf = (tag: string) => tag.replace(/^\d{4}_/, '');
      expect(nameOf(item.journalEntry.tag)).toBe(nameOf(candidate?.journalEntry.tag ?? ''));
    }
  });

  it('merged each snapshot with its own content (not the candidate file) and never lowered a when', () => {
    for (const item of chain.historical.merged) {
      const candidate = manifest.candidates.find((c) => c.key === item.candidateKey);
      // The snapshot id may be kept (0023) or new (0024); what is stable is that the file differs from the candidate's.
      expect(item.snapshotGitBlob).not.toBe(candidate?.snapshotGitBlob);
      expect(item.journalEntry.when).toBeGreaterThanOrEqual(candidate?.journalEntry.when ?? 0);
    }
  });

  it('pins separately reviewed additions, without rewriting the historical candidate archive', () => {
    expect(chain.historical.head.idx).toBe(24);
    expect(chain.additions.map((item) => item.journalEntry.tag)).toEqual([
      '0025_operation_recovery_receipts',
    ]);
    expect(chain.additions[0]?.sourceCommit).toBe('5fcbe22fcf285565e79f4c358055ae4e493535ab');
    expect(chain.additions[0]?.snapshot.prevId).toBe(chain.historical.head.snapshotId);
  });

  it('is what the real folder holds, up to the real head', () => {
    for (const item of chain.migrations) {
      const entry = journal.entries.find((candidate) => candidate.idx === item.journalEntry.idx);
      if (!entry) throw new Error(`the journal has no entry at idx ${item.journalEntry.idx}`);
      expect(entry).toEqual(item.journalEntry);
      expect(sha256OfFile(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`))).toBe(
        item.sqlSha256
      );
      expect(readSnapshotLink(REPO_MIGRATIONS_FOLDER, entry.idx)).toEqual(item.snapshot);
      expect(gitBlobIdOfFile(path.join(REPO_MIGRATIONS_FOLDER, `${entry.tag}.sql`))).toBe(
        item.sqlGitBlob
      );
      expect(
        gitBlobIdOfFile(
          path.join(REPO_MIGRATIONS_FOLDER, 'meta', `${padIdx(entry.idx)}_snapshot.json`)
        )
      ).toBe(item.snapshotGitBlob);
    }
  });

  describe('legacy cutoffs, each cut from the real folder', () => {
    const cutoffs = [
      baseIdx,
      ...chain.migrations.slice(0, -1).map((item) => item.journalEntry.idx),
    ];
    const created: string[] = [];
    afterAll(() => {
      for (const folder of created) removeTempDir(path.dirname(folder));
    });

    it.each(cutoffs.map((cut) => [cut]))(
      'cut at idx %i is a coherent chain whose snapshot head is the recorded one',
      (cut) => {
        const folder = copyFolderUpTo(REPO_MIGRATIONS_FOLDER, cut as number);
        created.push(folder);
        expect(validateMigrationFolder(folder)).toEqual([]);
        expect(readMigrationFiles({ migrationsFolder: folder })).toHaveLength((cut as number) + 1);
        const expectedSnapshotId =
          cut === baseIdx
            ? manifest.main.snapshotHeadId
            : chain.migrations.find((item) => item.journalEntry.idx === cut)?.snapshot.id;
        expect(readSnapshotLink(folder, cut as number)?.id).toBe(expectedSnapshotId);
      }
    );

    it.each(cutoffs.map((cut) => [cut]))(
      'a database at idx %i would apply every later real migration and skip none',
      (cut) => {
        const entries = journal.entries;
        const atCut = entries.filter((entry) => entry.idx <= (cut as number));
        const [step1, step2] = simulateDeployments([atCut, entries]);
        expect(step1?.skipped).toEqual([]);
        expect(step2?.skipped).toEqual([]);
        expect(step2?.applied).toEqual(
          entries.filter((entry) => entry.idx > (cut as number)).map((entry) => entry.tag)
        );
      }
    );

    it('applies every real migration on a fresh database, in journal order', () => {
      const [fresh] = simulateDeployments([journal.entries]);
      expect(fresh?.skipped).toEqual([]);
      expect(fresh?.applied).toEqual(journal.entries.map((entry) => entry.tag));
    });
  });

  describe('staged candidates that have not merged, as they claim to ship', () => {
    const unmerged = manifest.candidates.filter(
      (candidate) => !chain.migrations.some((item) => item.candidateKey === candidate.key)
    );

    it('still claim an idx at or below the real head and a snapshot parent that is no longer the head', () => {
      expect(unmerged.map((c) => c.key).sort()).toEqual(['customer', 'invoices', 'variant']);
      for (const candidate of unmerged) {
        expect(candidate.journalEntry.idx).toBeLessThanOrEqual(chain.head.idx);
        expect(candidate.snapshot.prevId).not.toBe(chain.head.snapshotId);
      }
    });

    it('would be skipped on a database at the real head exactly when their when is not above the head when', () => {
      for (const candidate of unmerged) {
        const [, step] = simulateDeployments([
          journal.entries,
          [...journal.entries, candidate.journalEntry],
        ]);
        expect(step?.skipped.includes(candidate.journalEntry.tag)).toBe(
          candidate.journalEntry.when <= chain.head.when
        );
      }
      const skipped = unmerged
        .filter((candidate) => candidate.journalEntry.when <= chain.head.when)
        .map((candidate) => candidate.key)
        .sort();
      expect(skipped).toEqual(['customer', 'invoices', 'variant']);
    });
  });
});
