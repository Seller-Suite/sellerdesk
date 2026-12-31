import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { makeTempDir, padIdx, ZERO_SNAPSHOT_ID } from '../../utils/migrationSequencing';

/**
 * Synthetic migration folders for the sequencing harness. Every table, function and id here is made up and
 * carries no real data. They are small, valid-by-default folders with one deliberate fault per scenario, so a
 * check that stops detecting its fault fails a test. Nothing here is a real or proposed migration.
 */
export type SyntheticMigration = {
  idx: number;
  tag: string;
  when: number;
  sql: string;
  snapshotId: string;
  snapshotPrevId: string;
  /** When false the SQL file is not written. */
  writeSql?: boolean;
  /** When false the snapshot file is not written. */
  writeSnapshot?: boolean;
};

export const SYNTHETIC_WHEN_BASE = 1_800_000_000_000;

/** Returns a stable made-up snapshot id for a letter, so scenarios read clearly. */
export function syntheticId(letter: string): string {
  const hex = letter.charCodeAt(0).toString(16).padStart(2, '0');
  return `${hex}${hex}${hex}${hex}-0000-4000-8000-${hex.repeat(6)}`;
}

/** Returns a valid chain of `count` migrations (idx 0 to count-1) with rising `when` and a linked snapshot chain. */
export function validSyntheticChain(count: number): SyntheticMigration[] {
  return Array.from({ length: count }, (_, idx) => {
    const letter = String.fromCharCode(97 + idx);
    return {
      idx,
      tag: `${padIdx(idx)}_synthetic_${letter}`,
      when: SYNTHETIC_WHEN_BASE + idx * 1000,
      sql: `CREATE TABLE "synthetic_${letter}" ("id" uuid PRIMARY KEY NOT NULL);`,
      snapshotId: syntheticId(letter),
      snapshotPrevId: idx === 0 ? ZERO_SNAPSHOT_ID : syntheticId(String.fromCharCode(96 + idx)),
    };
  });
}

/** Writes the migrations as a Drizzle folder into a new temporary directory and returns the folder path. */
export function writeSyntheticFolder(migrations: SyntheticMigration[]): string {
  const folder = path.join(makeTempDir('sd-migseq-synthetic-'), 'drizzle');
  mkdirSync(path.join(folder, 'meta'), { recursive: true });
  const entries = migrations.map(({ idx, tag, when }) => ({
    idx,
    version: '7',
    when,
    tag,
    breakpoints: true,
  }));
  writeFileSync(
    path.join(folder, 'meta', '_journal.json'),
    JSON.stringify({ version: '7', dialect: 'postgresql', entries }, null, 2)
  );
  for (const migration of migrations) {
    if (migration.writeSql !== false) {
      writeFileSync(path.join(folder, `${migration.tag}.sql`), migration.sql);
    }
    if (migration.writeSnapshot !== false) {
      writeFileSync(
        path.join(folder, 'meta', `${padIdx(migration.idx)}_snapshot.json`),
        JSON.stringify({
          id: migration.snapshotId,
          prevId: migration.snapshotPrevId,
          version: '7',
          dialect: 'postgresql',
          tables: {},
        })
      );
    }
  }
  return folder;
}

export type SyntheticScenario = {
  /** What the validator must report for this folder. An empty list means the folder is valid. */
  expectedCodes: string[];
  migrations: SyntheticMigration[];
};

/** One scenario per fault the validator must detect, plus the valid chain. Each is built fresh on every call. */
export function syntheticScenarios(): Record<string, SyntheticScenario> {
  const valid = () => validSyntheticChain(3);
  const withChange = (change: (chain: SyntheticMigration[]) => void) => {
    const chain = valid();
    change(chain);
    return chain;
  };
  return {
    valid: { expectedCodes: [], migrations: valid() },
    // A repeated idx also reuses its snapshot file name, so the snapshot chain breaks and an id repeats as well.
    duplicateIdxAndTag: {
      expectedCodes: [
        'DUPLICATE_IDX',
        'DUPLICATE_TAG',
        'IDX_NOT_SEQUENTIAL',
        'SNAPSHOT_CHAIN_BROKEN',
        'SNAPSHOT_ID_DUPLICATE',
      ],
      migrations: [
        ...valid(),
        { ...valid()[2]!, when: valid()[2]!.when + 1000, snapshotId: syntheticId('z') },
      ],
    },
    staleSnapshotParent: {
      expectedCodes: ['SNAPSHOT_CHAIN_BROKEN'],
      migrations: withChange((chain) => {
        chain[2]!.snapshotPrevId = chain[0]!.snapshotId;
      }),
    },
    whenAtHead: {
      expectedCodes: ['WHEN_NOT_INCREASING'],
      migrations: withChange((chain) => {
        chain[2]!.when = chain[1]!.when;
      }),
    },
    whenBelowHead: {
      expectedCodes: ['WHEN_NOT_INCREASING'],
      migrations: withChange((chain) => {
        chain[2]!.when = chain[0]!.when - 1;
      }),
    },
    tagPrefixMismatch: {
      expectedCodes: ['TAG_PREFIX_MISMATCH'],
      migrations: withChange((chain) => {
        chain[2]!.tag = '0009_wrong_prefix';
      }),
    },
    missingSql: {
      expectedCodes: ['SQL_MISSING'],
      migrations: withChange((chain) => {
        chain[2]!.writeSql = false;
      }),
    },
    missingSnapshot: {
      expectedCodes: ['SNAPSHOT_MISSING'],
      migrations: withChange((chain) => {
        chain[2]!.writeSnapshot = false;
      }),
    },
    reusedSnapshotId: {
      expectedCodes: ['SNAPSHOT_CHAIN_BROKEN', 'SNAPSHOT_ID_DUPLICATE'],
      migrations: withChange((chain) => {
        chain[2]!.snapshotId = chain[0]!.snapshotId;
        chain[2]!.snapshotPrevId = chain[0]!.snapshotId;
      }),
    },
  };
}

/** SQL pairs that each define the same kind of name twice, to prove the collision finder sees every kind. */
export const SYNTHETIC_COLLISION_SQL = {
  table: [
    'CREATE TABLE "synthetic_clash" ("id" uuid);',
    'CREATE TABLE "synthetic_clash" ("id" uuid);',
  ],
  index: [
    'CREATE INDEX "synthetic_clash" ON "t" ("a");',
    'CREATE UNIQUE INDEX "synthetic_clash" ON "t" ("b");',
  ],
  tableAgainstIndex: [
    'CREATE TABLE "synthetic_clash" ("id" uuid);',
    'CREATE INDEX "synthetic_clash" ON "t" ("a");',
  ],
  primaryKeyAgainstIndex: [
    'CREATE TABLE "a" ("id" uuid, CONSTRAINT "synthetic_clash" PRIMARY KEY("id"));',
    'CREATE INDEX "synthetic_clash" ON "b" ("x");',
  ],
  uniqueConstraint: [
    'CREATE TABLE "a" ("id" uuid, CONSTRAINT "synthetic_clash" UNIQUE("id"));',
    'CREATE TABLE "b" ("id" uuid, CONSTRAINT "synthetic_clash" UNIQUE("id"));',
  ],
  function: [
    'CREATE FUNCTION "public"."synthetic_clash"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;',
    'CREATE OR REPLACE FUNCTION synthetic_clash() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;',
  ],
  trigger: [
    'CREATE TRIGGER "synthetic_clash" BEFORE UPDATE ON "public"."a" FOR EACH ROW EXECUTE FUNCTION "public"."f"();',
    'CREATE TRIGGER "synthetic_clash" BEFORE UPDATE ON "public"."b" FOR EACH ROW EXECUTE FUNCTION "public"."f"();',
  ],
  column: [
    'ALTER TABLE "inbox_synthetic" ADD COLUMN "synthetic_clash" integer;',
    'ALTER TABLE "inbox_synthetic" ADD COLUMN "synthetic_clash" text;',
  ],
} as const;
