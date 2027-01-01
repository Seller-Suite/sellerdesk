import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  gitBlobIdOfFile,
  padIdx,
  readJournal,
  readSnapshotLink,
  sha256OfFile,
  type JournalEntry,
} from './migrationSequencing';

export const MERGED_CHAIN_FILE = path.resolve(
  __dirname,
  '../fixtures/migrationSequencing/mergedChain.json'
);

/** One migration that has actually merged into main above the journal head the original manifest recorded (0022). */
export type MergedMigration = {
  journalEntry: JournalEntry;
  /** The commit on main that brought the migration in. */
  mergeCommit: string;
  /** Key of the staged candidate in candidates.json whose SQL this migration came from. */
  candidateKey: string;
  sqlSha256: string;
  sqlGitBlob: string;
  /** The merged snapshot. It is regenerated at merge time, so its id differs from the candidate's. */
  snapshot: { id: string; prevId: string };
  snapshotGitBlob: string;
};

export type MergedChain = {
  /** The main commit this record was read from. */
  mainCommit: string;
  /** The journal head at that commit. */
  head: { idx: number; tag: string; when: number; snapshotId: string };
  /** Merged migrations in journal order, starting right above the original manifest's 0022 head. */
  merged: MergedMigration[];
};

/** Reads the committed record of the actual merged chain. */
export function readMergedChain(): MergedChain {
  return JSON.parse(readFileSync(MERGED_CHAIN_FILE, 'utf8')) as MergedChain;
}

/** Builds the merged-chain record from an extracted `git archive` of a main commit. */
export function mergedChainFromFolder(
  folder: string,
  mainCommit: string,
  sources: { idx: number; mergeCommit: string; candidateKey: string }[]
): MergedChain {
  const entries = readJournal(folder).entries;
  const head = entries.at(-1) as JournalEntry;
  return {
    mainCommit,
    head: {
      idx: head.idx,
      tag: head.tag,
      when: head.when,
      snapshotId: (readSnapshotLink(folder, head.idx) as { id: string }).id,
    },
    merged: sources.map((source) => {
      const entry = entries.find((candidate) => candidate.idx === source.idx) as JournalEntry;
      const sqlFile = path.join(folder, `${entry.tag}.sql`);
      return {
        journalEntry: entry,
        mergeCommit: source.mergeCommit,
        candidateKey: source.candidateKey,
        sqlSha256: sha256OfFile(sqlFile),
        sqlGitBlob: gitBlobIdOfFile(sqlFile),
        snapshot: readSnapshotLink(folder, entry.idx) as { id: string; prevId: string },
        snapshotGitBlob: gitBlobIdOfFile(
          path.join(folder, 'meta', `${padIdx(entry.idx)}_snapshot.json`)
        ),
      };
    }),
  };
}

/** Direct reviewed additions to the repository chain, separate from the historical 0022 candidate archive.
 * The source commit identifies the exact reviewed pre-merge artifact; it does not claim a merge commit.
 */
type RepositoryAddition = Omit<MergedMigration, 'mergeCommit' | 'candidateKey'> & {
  sourceCommit: string;
  candidateKey?: never;
};

export function readRepositoryChain() {
  const historical = readMergedChain();
  const additions = JSON.parse(
    readFileSync(
      path.resolve(__dirname, '../fixtures/migrationSequencing/repositoryAdditions.json'),
      'utf8'
    )
  ) as RepositoryAddition[];
  const migrations = [...historical.merged, ...additions];
  const latest = migrations.at(-1)!;
  return {
    head: {
      idx: latest.journalEntry.idx,
      tag: latest.journalEntry.tag,
      when: latest.journalEntry.when,
      snapshotId: latest.snapshot.id,
    },
    migrations,
    historical,
    additions,
  };
}
