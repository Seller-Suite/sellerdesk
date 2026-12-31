import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  definedObjectsInFolder,
  extractDefinedObjects,
  gitBlobIdOfFile,
  readJournal,
  readSnapshotLink,
  sha256OfFile,
  type DefinedObjects,
  type JournalEntry,
} from './migrationSequencing';

export const CANDIDATE_MANIFEST_FILE = path.resolve(
  __dirname,
  '../fixtures/migrationSequencing/candidates.json'
);

export type CandidateApproval = 'approved' | 'unapproved';

export type CandidateRecord = {
  key: string;
  label: string;
  /** `approved` only for the migration the owner has agreed to place at its claimed number. Everything else is unapproved. */
  approval: CandidateApproval;
  /** The exact commit the artifacts were read from. Read with `git archive`; never checked out. */
  sourceCommit: string;
  journalEntry: JournalEntry;
  snapshot: { id: string; prevId: string };
  sqlSha256: string;
  sqlGitBlob: string;
  snapshotGitBlob: string;
  /** Names the migration's SQL defines, extracted from the SQL text. The SQL itself is not stored in the repository. */
  objects: DefinedObjects;
};

export type UnavailableCandidate = { key: string; reason: string };

export type CandidateManifest = {
  main: {
    commit: string;
    journalHeadIdx: number;
    journalHeadTag: string;
    journalHeadWhen: number;
    snapshotHeadId: string;
  };
  candidates: CandidateRecord[];
  unavailable: UnavailableCandidate[];
};

/** Reads the committed candidate manifest. */
export function readCandidateManifest(): CandidateManifest {
  return JSON.parse(readFileSync(CANDIDATE_MANIFEST_FILE, 'utf8')) as CandidateManifest;
}

/** Builds a manifest record from an extracted `git archive` folder whose newest journal entry is the candidate's migration. */
export function candidateRecordFromFolder(
  folder: string,
  identity: Pick<CandidateRecord, 'key' | 'label' | 'approval' | 'sourceCommit'>
): CandidateRecord {
  const entry = readJournal(folder).entries.at(-1) as JournalEntry;
  const snapshot = readSnapshotLink(folder, entry.idx) as { id: string; prevId: string };
  const sqlFile = path.join(folder, `${entry.tag}.sql`);
  return {
    ...identity,
    journalEntry: entry,
    snapshot,
    sqlSha256: sha256OfFile(sqlFile),
    sqlGitBlob: gitBlobIdOfFile(sqlFile),
    snapshotGitBlob: gitBlobIdOfFile(
      path.join(folder, 'meta', `${String(entry.idx).padStart(4, '0')}_snapshot.json`)
    ),
    objects: extractDefinedObjects(readFileSync(sqlFile, 'utf8')),
  };
}

/** Builds the manifest's record of main from an extracted folder at the main commit. */
export function mainRecordFromFolder(folder: string, commit: string): CandidateManifest['main'] {
  const head = readJournal(folder).entries.at(-1) as JournalEntry;
  return {
    commit,
    journalHeadIdx: head.idx,
    journalHeadTag: head.tag,
    journalHeadWhen: head.when,
    snapshotHeadId: (readSnapshotLink(folder, head.idx) as { id: string }).id,
  };
}

/** Returns the objects every migration of a folder defines, for checking a candidate against what already exists. */
export function existingObjectsOf(folder: string): DefinedObjects {
  return definedObjectsInFolder(folder);
}
