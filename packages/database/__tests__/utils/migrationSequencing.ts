import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Reads an optional harness setting. It takes the source as a parameter so the settings stay out of turbo's env list. */
export function harnessSetting(
  name: string,
  source: Record<string, string | undefined> = process.env
): string | undefined {
  return source[name];
}

/**
 * The Drizzle folder the repository checks run against: the real one by default. Set
 * MIGRATION_SEQUENCING_FOLDER to another folder (for example an extracted `git archive`) to check it instead.
 * Tests only read it, and copy it before any change.
 */
export const REPO_MIGRATIONS_FOLDER =
  harnessSetting('MIGRATION_SEQUENCING_FOLDER') ?? path.resolve(__dirname, '../../drizzle');

/** True only when a run explicitly points the checks at another folder, such as an older archive. */
export const USES_ALTERNATE_FOLDER = harnessSetting('MIGRATION_SEQUENCING_FOLDER') !== undefined;

export const ZERO_SNAPSHOT_ID = '00000000-0000-0000-0000-000000000000';

export type JournalEntry = {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
};

export type Journal = { version: string; dialect: string; entries: JournalEntry[] };

export type FindingCode =
  | 'IDX_NOT_SEQUENTIAL'
  | 'DUPLICATE_IDX'
  | 'DUPLICATE_TAG'
  | 'TAG_PREFIX_MISMATCH'
  | 'WHEN_NOT_INCREASING'
  | 'SQL_MISSING'
  | 'SQL_ORPHAN'
  | 'SNAPSHOT_MISSING'
  | 'SNAPSHOT_ORPHAN'
  | 'SNAPSHOT_ID_DUPLICATE'
  | 'SNAPSHOT_CHAIN_BROKEN';

export type Finding = { code: FindingCode; detail: string };

export type DefinedObjects = {
  tables: string[];
  columns: string[];
  indexes: string[];
  /** Primary-key and unique constraints. Postgres backs each with an index in the same namespace as tables. */
  relationConstraints: string[];
  /** Every constraint name, including foreign keys and checks. Postgres scopes these to a table. */
  constraints: string[];
  functions: string[];
  triggers: string[];
};

export type Collision = {
  kind: 'relation' | 'function' | 'trigger' | 'constraint' | 'column';
  /** True when Postgres itself would reject the second definition; false when only the naming convention clashes. */
  strict: boolean;
  name: string;
  owners: string[];
};

/** Pads a journal index to the four digits used in migration and snapshot file names. */
export function padIdx(idx: number): string {
  return String(idx).padStart(4, '0');
}

/** Returns the sha256 of a file's bytes as hex. */
export function sha256OfFile(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

/** Returns the Git blob id (sha1 of "blob <size>\0<bytes>") of a file, so it can be compared with `git rev-parse`. */
export function gitBlobIdOfFile(file: string): string {
  const bytes = readFileSync(file);
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** Reads and parses a folder's meta/_journal.json. */
export function readJournal(folder: string): Journal {
  return JSON.parse(readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;
}

/** Reads the id and prevId of a snapshot, or null when the file does not exist. */
export function readSnapshotLink(
  folder: string,
  idx: number
): { id: string; prevId: string } | null {
  const file = path.join(folder, 'meta', `${padIdx(idx)}_snapshot.json`);
  if (!existsSync(file)) return null;
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { id: string; prevId: string };
  return { id: parsed.id, prevId: parsed.prevId };
}

/**
 * Checks one migrations folder for the rules that keep Drizzle's journal, files and snapshot chain coherent.
 * Pure read: it never writes to the folder.
 */
export function validateMigrationFolder(folder: string): Finding[] {
  const findings: Finding[] = [];
  const entries = readJournal(folder).entries;
  const seenIdx = new Set<number>();
  const seenTags = new Set<string>();
  const seenSnapshotIds = new Map<string, string>();
  let previousSnapshotId: string | null = null;

  entries.forEach((entry, position) => {
    const label = `${entry.tag} (position ${position})`;
    if (seenIdx.has(entry.idx)) {
      findings.push({ code: 'DUPLICATE_IDX', detail: `${label} repeats idx ${entry.idx}` });
    }
    seenIdx.add(entry.idx);
    if (entry.idx !== position) {
      findings.push({
        code: 'IDX_NOT_SEQUENTIAL',
        detail: `${label} has idx ${entry.idx}, expected ${position}`,
      });
    }
    if (seenTags.has(entry.tag)) {
      findings.push({ code: 'DUPLICATE_TAG', detail: `${entry.tag} is listed twice` });
    }
    seenTags.add(entry.tag);
    if (!entry.tag.startsWith(`${padIdx(entry.idx)}_`)) {
      findings.push({
        code: 'TAG_PREFIX_MISMATCH',
        detail: `${entry.tag} does not start with ${padIdx(entry.idx)}_`,
      });
    }
    const previous = entries[position - 1];
    if (previous && entry.when <= previous.when) {
      findings.push({
        code: 'WHEN_NOT_INCREASING',
        detail: `${entry.tag} when ${entry.when} is not above ${previous.tag} when ${previous.when}`,
      });
    }
    if (!existsSync(path.join(folder, `${entry.tag}.sql`))) {
      findings.push({ code: 'SQL_MISSING', detail: `${entry.tag}.sql does not exist` });
    }

    const link = readSnapshotLink(folder, entry.idx);
    if (!link) {
      findings.push({
        code: 'SNAPSHOT_MISSING',
        detail: `meta/${padIdx(entry.idx)}_snapshot.json does not exist`,
      });
      return;
    }
    const expectedParent = previousSnapshotId ?? ZERO_SNAPSHOT_ID;
    if (link.prevId !== expectedParent) {
      findings.push({
        code: 'SNAPSHOT_CHAIN_BROKEN',
        detail: `${entry.tag} snapshot prevId ${link.prevId} is not the previous snapshot id ${expectedParent}`,
      });
    }
    const earlier = seenSnapshotIds.get(link.id);
    if (earlier) {
      findings.push({
        code: 'SNAPSHOT_ID_DUPLICATE',
        detail: `${entry.tag} reuses the snapshot id of ${earlier}`,
      });
    }
    seenSnapshotIds.set(link.id, entry.tag);
    previousSnapshotId = link.id;
  });

  const journalTags = new Set(entries.map((entry) => entry.tag));
  for (const file of readdirSync(folder)) {
    if (file.endsWith('.sql') && !journalTags.has(file.slice(0, -'.sql'.length))) {
      findings.push({ code: 'SQL_ORPHAN', detail: `${file} is not in the journal` });
    }
  }
  const journalIdx = new Set(entries.map((entry) => padIdx(entry.idx)));
  for (const file of readdirSync(path.join(folder, 'meta'))) {
    const match = /^(\d{4})_snapshot\.json$/.exec(file);
    if (match && !journalIdx.has(match[1] as string)) {
      findings.push({ code: 'SNAPSHOT_ORPHAN', detail: `meta/${file} has no journal entry` });
    }
  }
  return findings;
}

/** Collects every name matched by `pattern`'s first capture group in `text`. */
function captureAll(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((match) => match[1] as string);
}

/**
 * Extracts the names a migration's SQL defines, by matching the statement shapes Drizzle and this repo's
 * hand-written migrations use. It reads text only and does not run the SQL.
 */
export function extractDefinedObjects(sqlText: string): DefinedObjects {
  const columns = [...sqlText.matchAll(/ALTER TABLE "([^"]+)" ADD COLUMN "([^"]+)"/g)].map(
    (match) => `${match[1]}.${match[2]}`
  );
  return {
    tables: captureAll(sqlText, /CREATE TABLE "([^"]+)"/g),
    columns,
    indexes: captureAll(sqlText, /CREATE (?:UNIQUE )?INDEX "([^"]+)"/g),
    relationConstraints: captureAll(sqlText, /CONSTRAINT "([^"]+)" (?:PRIMARY KEY|UNIQUE)/g),
    constraints: captureAll(sqlText, /CONSTRAINT "([^"]+)"/g),
    functions: captureAll(
      sqlText,
      /CREATE (?:OR REPLACE )?FUNCTION (?:"public"\.)?"?([A-Za-z0-9_]+)"?\s*\(/g
    ),
    triggers: captureAll(sqlText, /CREATE TRIGGER "([^"]+)"/g),
  };
}

/** Merges several extractions into one, for example every migration already in a folder. */
export function mergeDefinedObjects(parts: DefinedObjects[]): DefinedObjects {
  const merged: DefinedObjects = {
    tables: [],
    columns: [],
    indexes: [],
    relationConstraints: [],
    constraints: [],
    functions: [],
    triggers: [],
  };
  for (const part of parts) {
    for (const key of Object.keys(merged) as (keyof DefinedObjects)[]) {
      merged[key].push(...part[key]);
    }
  }
  return merged;
}

/** Extracts and merges the objects defined by the migrations of a folder whose journal idx is at most `upToIdx`. */
export function definedObjectsInFolder(folder: string, upToIdx = Number.POSITIVE_INFINITY) {
  return mergeDefinedObjects(
    readJournal(folder)
      .entries.filter((entry) => entry.idx <= upToIdx)
      .map((entry) =>
        extractDefinedObjects(readFileSync(path.join(folder, `${entry.tag}.sql`), 'utf8'))
      )
  );
}

/** Returns the names of one kind that more than one owner defines, with the owners that do. */
function collisionsOfKind(
  kind: Collision['kind'],
  strict: boolean,
  names: Map<string, Set<string>>
): Collision[] {
  return [...names.entries()]
    .filter(([, owners]) => owners.size > 1)
    .map(([name, owners]) => ({ kind, strict, name, owners: [...owners].sort() }));
}

/**
 * Finds names defined by more than one owner. Tables, indexes and primary-key or unique constraints share one
 * Postgres namespace, so a clash there is strict. Function names clash in the public schema when the argument
 * lists match, which text matching cannot tell, so a function clash is reported as strict and left to a human.
 * Trigger, other constraint and column names are scoped to a table, so a clash there is only a convention clash.
 */
export function findObjectCollisions(owners: Record<string, DefinedObjects>): Collision[] {
  const byKind = (pick: (objects: DefinedObjects) => string[]) => {
    const names = new Map<string, Set<string>>();
    for (const [owner, objects] of Object.entries(owners)) {
      for (const name of pick(objects)) {
        names.set(name, (names.get(name) ?? new Set()).add(owner));
      }
    }
    return names;
  };
  return [
    ...collisionsOfKind(
      'relation',
      true,
      byKind((o) => [...o.tables, ...o.indexes, ...o.relationConstraints])
    ),
    ...collisionsOfKind(
      'function',
      true,
      byKind((o) => o.functions)
    ),
    ...collisionsOfKind(
      'trigger',
      false,
      byKind((o) => o.triggers)
    ),
    ...collisionsOfKind(
      'constraint',
      false,
      byKind((o) => o.constraints)
    ),
    ...collisionsOfKind(
      'column',
      true,
      byKind((o) => o.columns)
    ),
  ];
}

/**
 * Models `PgDialect.migrate` in drizzle-orm 0.45.x: it reads the newest `created_at` once, then applies every
 * journal entry whose `when` is above it. An entry at or below it is skipped without any error.
 */
export function wouldMigratorApply(lastAppliedWhen: number | null, entryWhen: number): boolean {
  return lastAppliedWhen === null || lastAppliedWhen < entryWhen;
}

export type DeploymentStep = { journalTags: string[]; applied: string[]; skipped: string[] };

/**
 * Replays successive deployments. Each step is the journal as shipped at that time; the migrator applies the
 * entries above the newest recorded `when`, and records the `when` of what it applied. An entry skipped once
 * stays skipped in every later step, because the newest recorded `when` only moves up.
 */
export function simulateDeployments(steps: JournalEntry[][]): DeploymentStep[] {
  let lastApplied: number | null = null;
  const recorded = new Set<string>();
  return steps.map((entries) => {
    const before = lastApplied;
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const entry of entries) {
      if (recorded.has(entry.tag)) continue;
      if (wouldMigratorApply(before, entry.when)) {
        applied.push(entry.tag);
        recorded.add(entry.tag);
        lastApplied = Math.max(lastApplied ?? 0, entry.when);
      } else {
        skipped.push(entry.tag);
      }
    }
    return { journalTags: entries.map((entry) => entry.tag), applied, skipped };
  });
}

/** Creates an empty temporary directory and returns its path. The caller removes it with `removeTempDir`. */
export function makeTempDir(prefix = 'sd-migseq-'): string {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

/** Removes a temporary directory created by `makeTempDir`. */
export function removeTempDir(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/**
 * Copies a migrations folder into a new temporary directory, keeping only journal entries up to `upToIdx`
 * (and their SQL and snapshot files). The source folder is never changed.
 */
export function copyFolderUpTo(source: string, upToIdx = Number.POSITIVE_INFINITY): string {
  const target = path.join(makeTempDir(), 'drizzle');
  cpSync(source, target, { recursive: true });
  const journal = readJournal(target);
  const dropped = journal.entries.filter((entry) => entry.idx > upToIdx);
  journal.entries = journal.entries.filter((entry) => entry.idx <= upToIdx);
  for (const entry of dropped) {
    rmSync(path.join(target, `${entry.tag}.sql`), { force: true });
    rmSync(path.join(target, 'meta', `${padIdx(entry.idx)}_snapshot.json`), { force: true });
  }
  writeFileSync(path.join(target, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  return target;
}

export type OverlayMigration = {
  entry: JournalEntry;
  sqlText: string;
  /** The migration's own snapshot file contents, or null when the overlay carries none. */
  snapshotText: string | null;
};

export type OverlayResult = { folder: string; snapshotFileCollisions: string[] };

/**
 * Builds a temporary folder from a base folder plus candidate migrations appended exactly as claimed: the
 * candidate's own idx, tag, `when` and snapshot are kept, nothing is renumbered. A snapshot file that already
 * exists under the same name is recorded as a collision and left as the earlier file.
 */
export function buildOverlayFolder(
  baseFolder: string,
  migrations: OverlayMigration[],
  baseUpToIdx = Number.POSITIVE_INFINITY
): OverlayResult {
  const folder = copyFolderUpTo(baseFolder, baseUpToIdx);
  const journal = readJournal(folder);
  const snapshotFileCollisions: string[] = [];
  for (const migration of migrations) {
    journal.entries.push(migration.entry);
    writeFileSync(path.join(folder, `${migration.entry.tag}.sql`), migration.sqlText);
    const snapshotFile = path.join(folder, 'meta', `${padIdx(migration.entry.idx)}_snapshot.json`);
    if (migration.snapshotText === null) continue;
    if (existsSync(snapshotFile)) {
      snapshotFileCollisions.push(path.basename(snapshotFile));
    } else {
      mkdirSync(path.dirname(snapshotFile), { recursive: true });
      writeFileSync(snapshotFile, migration.snapshotText);
    }
  }
  writeFileSync(path.join(folder, 'meta', '_journal.json'), JSON.stringify(journal, null, 2));
  return { folder, snapshotFileCollisions };
}

/** Returns the sorted distinct finding codes, which is what most assertions compare. */
export function findingCodes(findings: Finding[]): FindingCode[] {
  return [...new Set(findings.map((finding) => finding.code))].sort();
}

/**
 * Returns the entry with `when` raised to one above `headWhen` when it is not already above it. This is the
 * rule a merger applies when a candidate lands after a newer migration; it is used here only on in-memory copies.
 */
export function raiseWhenAboveHead(entry: JournalEntry, headWhen: number): JournalEntry {
  return entry.when > headWhen ? entry : { ...entry, when: headWhen + 1 };
}

/**
 * Compares the journal entries above `baseIdx` with the recorded merged chain. The real folder must hold exactly
 * the recorded entries: a missing or an unrecorded one is a finding. Only an explicitly chosen alternate folder
 * (`allowLegacyPrefix`) may stop short of the recorded head, and even then it may hold nothing the record lacks.
 */
export function ceilingFindings(
  entries: JournalEntry[],
  merged: { journalEntry: JournalEntry }[],
  baseIdx: number,
  allowLegacyPrefix: boolean
): string[] {
  const above = entries.filter((entry) => entry.idx > baseIdx);
  const findings: string[] = [];
  if (above.length > merged.length) {
    findings.push(
      `journal holds ${above.length - merged.length} entry above the recorded head that the record lacks`
    );
  }
  if (!allowLegacyPrefix && above.length < merged.length) {
    findings.push(`journal is missing ${merged.length - above.length} recorded migration(s)`);
  }
  above.slice(0, merged.length).forEach((entry, position) => {
    const expected = merged[position]?.journalEntry;
    if (JSON.stringify(entry) !== JSON.stringify(expected)) {
      findings.push(`entry at position ${position} differs from the record: ${entry.tag}`);
    }
  });
  return findings;
}
