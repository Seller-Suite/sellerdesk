import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { stockMovements } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import {
  explainRowValuePage,
  explainStockHistoryPage,
  expectedLedgerOrder,
  firstDifferenceIndex,
  ledgerScans,
  LEDGER_BASE_TIME,
  planNodes,
  readStockHistoryPage,
  rowValuePageQuery,
  seedLedgerRows,
  seedWorkspaceWithVariants,
  TIE_RUN_LENGTH,
  TIE_RUN_START,
  walkStockHistory,
  type KeysetAnchor,
  type KeysetFilters,
  type PlanNode,
  type SeededWorkspace,
} from '../utils/stockHistoryKeyset';
import { PG_ERROR_CODES, rejectedPgCode } from '../utils/pgError';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';

jest.setTimeout(600_000);

const PREVIOUS_MIGRATION_TAG = '0021_order_fulfilment_method';
const NEW_MIGRATION_TAG = '0022_stock_history_keyset_indexes';
const WORKSPACE_INDEX = 'stock_movements_idx_2';
const VARIANT_INDEX = 'stock_movements_idx_3';
const PAGE_SIZE = 250;
const WALK_PAGE_SIZE = 1000;
const LEDGER_BASE_MS = Date.parse(LEDGER_BASE_TIME);
const ROWS_A = 200_000;
const ROWS_B = 80_000;
const ROWS_C = 20_000;

type Entry = { id: string; createdAt: Date };

/** True when any node of the plan sorts, including an incremental sort. */
function hasSortNode(root: PlanNode): boolean {
  return planNodes(root).some((node) => node['Node Type'].includes('Sort'));
}

/** Reads the migration journal entries of a migrations folder. */
function journalEntries(folder: string): { idx: number; tag: string }[] {
  const journal = JSON.parse(readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  return journal.entries;
}

/**
 * Copies the migrations folder keeping only journal entries up to `lastIdx`, so a later migration never changes
 * what "before" or "target" means: 21 is the 0021 database, 22 is the database with the index migration.
 */
function copyMigrationsUpTo(lastIdx: number, expectedLastTag: string): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  try {
    cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
    const journalPath = path.join(target, 'meta', '_journal.json');
    const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
    expect(journal.entries.at(-1)?.tag).toBe(expectedLastTag);
    writeFileSync(journalPath, JSON.stringify(journal, null, 2));
    for (const file of readdirSync(target)) {
      const number = /^(\d{4})_.*\.sql$/.exec(file)?.[1];
      if (number !== undefined && Number(number) > lastIdx) rmSync(path.join(target, file));
    }
    return target;
  } catch (error) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      // Preserve the original setup failure if temporary cleanup also failed.
    }
    throw error;
  }
}

/** Lists the stock_movements index definitions by name, so two databases or two moments compare exactly. */
async function ledgerIndexDefinitions(db: TestDatabase['db']): Promise<Record<string, string>> {
  const rows = await db.execute<{ indexname: string; indexdef: string }>(
    sql`select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'stock_movements' order by indexname`
  );
  return Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef]));
}

/** A fingerprint of every stock_movements row (all columns, in id order) plus per-workspace counts. */
async function ledgerFingerprint(db: TestDatabase['db']) {
  const [hash] = await db.execute<{ hash: string; total: number }>(
    sql`select md5(string_agg(movement::text, '|' order by id)) as hash, count(*)::int as total from stock_movements movement`
  );
  const perWorkspace = await db.execute<{ workspace_id: string; total: number }>(
    sql`select workspace_id, count(*)::int as total from stock_movements group by workspace_id order by workspace_id`
  );
  return { ...hash, perWorkspace };
}

/** The anchor that makes the next page start right after the entry at `index` of a newest-first list. */
function anchorAt(entries: Entry[], index: number): KeysetAnchor {
  const entry = entries[index]!;
  return { id: entry.id, createdAt: entry.createdAt };
}

/** The first and last positions of the entries sharing the tie run's millisecond in a newest-first list. */
function tieRunBounds(entries: Entry[]) {
  const tieMs = LEDGER_BASE_MS + Math.floor((TIE_RUN_START * 3) / 7);
  const positions = entries
    .map((entry, position) => (entry.createdAt.getTime() === tieMs ? position : -1))
    .filter((position) => position >= 0);
  return { first: positions[0]!, last: positions.at(-1)!, count: positions.length };
}

/** Walks all pages and checks the concatenation equals the independently sorted expectation. */
async function expectFullWalkMatches(
  db: TestDatabase['db'],
  workspaceId: string,
  filters: KeysetFilters,
  limit: number,
  expected: Entry[]
) {
  const pages = await walkStockHistory(db, workspaceId, filters, limit);
  const walked = pages.flat();
  const expectedIds = expected.map((entry) => entry.id);
  expect(walked).toHaveLength(expectedIds.length);
  expect(new Set(walked).size).toBe(walked.length);
  expect(firstDifferenceIndex(walked, expectedIds)).toBe(-1);
  pages.slice(0, -1).forEach((page) => expect(page).toHaveLength(limit));
  expect(pages.at(-1)!.length).toBeGreaterThan(0);
  return pages;
}

describe('stock history keyset indexes: upgrading a 0021 database with a representative ledger', () => {
  let test: TestDatabase;
  let previousFolder: string;
  let targetFolder: string;
  let workspaceA: SeededWorkspace;
  let workspaceB: SeededWorkspace;
  let workspaceC: SeededWorkspace;
  let orderA: Entry[];
  let orderAVariants: Entry[][];
  let fingerprintBefore: Awaited<ReturnType<typeof ledgerFingerprint>>;
  let indexesBefore: Record<string, string>;
  let plansBefore: PlanNode[];
  let fingerprintWithDefaultRow: Awaited<ReturnType<typeof ledgerFingerprint>>;
  let fingerprintAfterUpgrade: Awaited<ReturnType<typeof ledgerFingerprint>>;
  let defaultedBefore: typeof stockMovements.$inferSelect | undefined;
  let defaultedAfter: typeof stockMovements.$inferSelect | undefined;
  let defaultsCheckedAt: number;

  beforeAll(async () => {
    previousFolder = copyMigrationsUpTo(21, PREVIOUS_MIGRATION_TAG);
    targetFolder = copyMigrationsUpTo(22, NEW_MIGRATION_TAG);
    test = await createTestDatabase(previousFolder);
    const { db } = test;
    // Three synthetic tenants on one clock: A is large with four variants, B and C interleave with it.
    workspaceA = await seedWorkspaceWithVariants(db, 4);
    workspaceB = await seedWorkspaceWithVariants(db, 2);
    workspaceC = await seedWorkspaceWithVariants(db, 1);
    await seedLedgerRows(db, workspaceA, 'A', ROWS_A);
    await seedLedgerRows(db, workspaceB, 'B', ROWS_B);
    await seedLedgerRows(db, workspaceC, 'C', ROWS_C);
    await db.execute(sql`analyze`);
    orderA = await expectedLedgerOrder(db, workspaceA.workspaceId, {});
    orderAVariants = await Promise.all(
      workspaceA.variantIds.map((variantId) =>
        expectedLedgerOrder(db, workspaceA.workspaceId, { variantId })
      )
    );
    fingerprintBefore = await ledgerFingerprint(db);
    indexesBefore = await ledgerIndexDefinitions(db);

    // Capture the actual 0021 plans before upgrading the single seeded fixture. No test is
    // responsible for moving the database to 0022, so selecting or reordering individual tests
    // cannot leave post-upgrade assertions running against the old schema.
    plansBefore = [];
    for (const [filters, order] of [
      [{}, orderA],
      [{ variantId: workspaceA.variantIds[0]! }, orderAVariants[0]!],
      [{ variantId: workspaceA.variantIds[3]! }, orderAVariants[3]!],
    ] as const) {
      const { root } = await explainStockHistoryPage(
        db,
        workspaceA.workspaceId,
        filters,
        anchorAt(order, 1_000),
        PAGE_SIZE
      );
      plansBefore.push(root);
    }

    // Defaults before the upgrade: a row given only its required columns.
    [defaultedBefore] = await db
      .insert(stockMovements)
      .values({
        workspaceId: workspaceC.workspaceId,
        variantId: workspaceC.variantIds[0]!,
        kind: 'adjustment',
        quantity: 1,
        reason: 'Default check before 0022',
      })
      .returning();
    fingerprintWithDefaultRow = await ledgerFingerprint(db);

    await migrate(db, { migrationsFolder: targetFolder });
    await db.execute(sql`analyze stock_movements`);

    fingerprintAfterUpgrade = await ledgerFingerprint(db);

    // Defaults after the upgrade are the same as before.
    [defaultedAfter] = await db
      .insert(stockMovements)
      .values({
        workspaceId: workspaceC.workspaceId,
        variantId: workspaceC.variantIds[0]!,
        kind: 'adjustment',
        quantity: 1,
        reason: 'Default check after 0022',
      })
      .returning();
    defaultsCheckedAt = Date.now();
  });

  afterAll(async () => {
    try {
      await test?.dispose();
    } finally {
      try {
        if (previousFolder) rmSync(previousFolder, { recursive: true, force: true });
      } finally {
        if (targetFolder) rmSync(targetFolder, { recursive: true, force: true });
      }
    }
  });

  it('starts from a representative ledger: three tenants, ties, a tie run and a rare variant', () => {
    expect(orderA).toHaveLength(ROWS_A);
    // The seed spreads rows 60%, 25%, 10% and 5% over the four variants.
    expect(orderAVariants.map((entries) => entries.length)).toEqual([
      120_000, 50_000, 20_000, 10_000,
    ]);
    expect(fingerprintBefore.total).toBe(ROWS_A + ROWS_B + ROWS_C);
    expect(Object.keys(indexesBefore).sort()).toEqual([
      'stock_movements_idx_0',
      'stock_movements_idx_1',
      'stock_movements_key_0',
      'stock_movements_pkey',
    ]);
    // idx_1 is created as created_at DESC NULLS LAST, which is not the order of "created_at desc".
    expect(indexesBefore.stock_movements_idx_1).toContain('created_at DESC NULLS LAST');
    const run = tieRunBounds(orderA);
    expect(run.count).toBeGreaterThanOrEqual(TIE_RUN_LENGTH);
    // The tie run is deep in the ledger, and a page boundary falls inside it for every page size used.
    expect(run.first).toBeGreaterThan(ROWS_A / 3);
    expect(run.last - run.first + 1).toBe(run.count);
    expect(run.count).toBeGreaterThan(2 * PAGE_SIZE);
  });

  it('before the migration no index gives the reader order, so the natural plan sorts', () => {
    expect(plansBefore).toHaveLength(3);
    for (const root of plansBefore) {
      expect(hasSortNode(root)).toBe(true);
      const indexes = ledgerScans(root).map((node) => node['Index Name']);
      expect(indexes).not.toContain(WORKSPACE_INDEX);
      expect(indexes).not.toContain(VARIANT_INDEX);
    }
  });

  it('applies 0022 additively: rows, defaults, constraints and the older indexes are unchanged', async () => {
    const { db } = test;
    expect(fingerprintAfterUpgrade).toEqual(fingerprintWithDefaultRow);
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(journalEntries(targetFolder).length);

    const indexesAfter = await ledgerIndexDefinitions(db);
    expect(Object.keys(indexesAfter).sort()).toEqual(
      [...Object.keys(indexesBefore), WORKSPACE_INDEX, VARIANT_INDEX].sort()
    );
    for (const [name, definition] of Object.entries(indexesBefore)) {
      expect(indexesAfter[name]).toBe(definition);
    }
    expect(indexesAfter[WORKSPACE_INDEX]).toContain('(workspace_id, created_at DESC, id DESC)');
    expect(indexesAfter[VARIANT_INDEX]).toContain(
      '(workspace_id, variant_id, created_at DESC, id DESC)'
    );
    const state = await db.execute<{ indisvalid: boolean; indisready: boolean }>(
      sql`select indisvalid, indisready from pg_index where indexrelid in ('stock_movements_idx_2'::regclass, 'stock_movements_idx_3'::regclass)`
    );
    expect(state).toEqual([
      { indisvalid: true, indisready: true },
      { indisvalid: true, indisready: true },
    ]);

    for (const row of [defaultedBefore!, defaultedAfter!]) {
      expect(row.id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
      );
      expect(row.inspected).toBe(false);
      expect(row.orderItemId).toBeNull();
      expect(row.createdByMemberId).toBeNull();
      expect(Math.abs(row.createdAt.getTime() - defaultsCheckedAt)).toBeLessThan(10 * 60_000);
    }
    // The append-only guard and the constraints still hold.
    await expect(
      rejectedPgCode(
        db
          .update(stockMovements)
          .set({ quantity: 2 })
          .where(eq(stockMovements.id, defaultedAfter!.id))
      )
    ).resolves.toBe(PG_ERROR_CODES.RESTRICT_VIOLATION);
    await expect(
      rejectedPgCode(
        db.insert(stockMovements).values({
          workspaceId: workspaceC.workspaceId,
          variantId: workspaceC.variantIds[0]!,
          kind: 'adjustment',
          quantity: 0,
          reason: 'Zero is refused',
        })
      )
    ).resolves.toBe(PG_ERROR_CODES.CHECK_VIOLATION);
  });

  it('walks the whole workspace and every variant in exact newest-first order with no duplicates', async () => {
    const { db } = test;
    const pages = await expectFullWalkMatches(
      db,
      workspaceA.workspaceId,
      {},
      WALK_PAGE_SIZE,
      orderA
    );
    expect(pages).toHaveLength(ROWS_A / WALK_PAGE_SIZE);
    for (const [position, variantId] of workspaceA.variantIds.entries()) {
      await expectFullWalkMatches(
        db,
        workspaceA.workspaceId,
        { variantId },
        position === 3 ? 200 : WALK_PAGE_SIZE,
        orderAVariants[position]!
      );
    }
  });

  it('never reads another tenant, even when its rows tie on time and an anchor comes from elsewhere', async () => {
    const { db } = test;
    const orderB = await expectedLedgerOrder(db, workspaceB.workspaceId, {});
    const orderBVariant = await expectedLedgerOrder(db, workspaceB.workspaceId, {
      variantId: workspaceB.variantIds[1]!,
    });
    const orderC = await expectedLedgerOrder(db, workspaceC.workspaceId, {});
    await expectFullWalkMatches(db, workspaceB.workspaceId, {}, WALK_PAGE_SIZE, orderB);
    await expectFullWalkMatches(
      db,
      workspaceB.workspaceId,
      { variantId: workspaceB.variantIds[1]! },
      WALK_PAGE_SIZE,
      orderBVariant
    );
    // C has a single variant, so the workspace walk and the variant walk are the same sequence.
    await expectFullWalkMatches(db, workspaceC.workspaceId, {}, WALK_PAGE_SIZE, orderC);

    // A's rows and B's rows share exact timestamps. An anchor taken from B, used in A, returns only A's rows.
    const foreignAnchor = anchorAt(orderB, 60_000);
    const idsOfA = new Set(orderA.map((entry) => entry.id));
    const page = await readStockHistoryPage(
      db,
      workspaceA.workspaceId,
      {},
      foreignAnchor,
      WALK_PAGE_SIZE
    );
    expect(page.ids).toHaveLength(WALK_PAGE_SIZE);
    expect(page.ids.every((id) => idsOfA.has(id))).toBe(true);
    // A variant of another workspace names no rows in this one.
    const crossVariant = await readStockHistoryPage(
      db,
      workspaceA.workspaceId,
      { variantId: workspaceB.variantIds[0]! },
      null,
      WALK_PAGE_SIZE
    );
    expect(crossVariant.ids).toEqual([]);
    expect(crossVariant.next).toBeNull();
  });

  it('returns the exact next page at deep and tie-run boundaries, with and without a variant', async () => {
    const { db } = test;
    const cases: [KeysetFilters, Entry[]][] = [
      [{}, orderA],
      [{ variantId: workspaceA.variantIds[0]! }, orderAVariants[0]!],
      [{ variantId: workspaceA.variantIds[2]! }, orderAVariants[2]!],
    ];
    for (const [filters, order] of cases) {
      const run = tieRunBounds(order);
      // The page is at most a third of the tie run, so page boundaries fall inside the run.
      const pageSize = Math.min(PAGE_SIZE, Math.floor(run.count / 3));
      expect(pageSize).toBeGreaterThan(10);
      // First, middle and last row of the tie run, the rows either side of it, the top and the very end.
      const positions = [
        0,
        run.first - 1,
        run.first,
        run.first + Math.floor(run.count / 2),
        run.last - 1,
        run.last,
        run.last + 1,
        order.length - 3,
        order.length - 1,
      ];
      for (const position of positions) {
        const page = await readStockHistoryPage(
          db,
          workspaceA.workspaceId,
          filters,
          anchorAt(order, position),
          pageSize
        );
        const expectedIds = order.slice(position + 1, position + 1 + pageSize).map((e) => e.id);
        expect(page.ids).toEqual(expectedIds);
        expect(page.next === null).toBe(position + 1 + pageSize >= order.length);
      }
    }
  });

  it('honours the time window filters together with the keyset', async () => {
    const { db } = test;
    const window = { fromMs: LEDGER_BASE_MS + 20_000, toMs: LEDGER_BASE_MS + 44_000 };
    for (const variantId of [undefined, workspaceA.variantIds[1]!]) {
      const filters: KeysetFilters = { ...window, ...(variantId ? { variantId } : {}) };
      const expected = await expectedLedgerOrder(db, workspaceA.workspaceId, filters);
      expect(expected.length).toBeGreaterThan(TIE_RUN_LENGTH);
      expect(tieRunBounds(expected).count).toBeGreaterThan(0);
      await expectFullWalkMatches(db, workspaceA.workspaceId, filters, 300, expected);
    }
  });

  it('plans the page reads with the new indexes: ordered scan, no sort, stops at the limit', async () => {
    const { db } = test;
    const cases: [string, KeysetFilters, Entry[], string][] = [
      ['workspace', {}, orderA, WORKSPACE_INDEX],
      ['variant', { variantId: workspaceA.variantIds[0]! }, orderAVariants[0]!, VARIANT_INDEX],
      ['rare variant', { variantId: workspaceA.variantIds[3]! }, orderAVariants[3]!, VARIANT_INDEX],
    ];
    for (const [, filters, order, indexName] of cases) {
      for (const depth of [0, 1_000, order.length / 2]) {
        const anchor = depth ? anchorAt(order, depth - 1) : null;
        const { root } = await explainStockHistoryPage(
          db,
          workspaceA.workspaceId,
          filters,
          anchor,
          PAGE_SIZE
        );
        expect(root['Node Type']).toBe('Limit');
        expect(hasSortNode(root)).toBe(false);
        const scans = ledgerScans(root);
        expect(scans).toHaveLength(1);
        const [scan] = scans;
        expect(scan!['Node Type']).toBe('Index Scan');
        expect(scan!['Index Name']).toBe(indexName);
        // The ordered scan stops at the page: limit + 1 rows, never the whole workspace or variant.
        expect(scan!['Actual Rows']).toBe(PAGE_SIZE + 1);
        // Limitation, recorded as it is: the OR bound is a filter, not an index bound, so the scan
        // reads and discards every row newer than the anchor. Depth, not page size, sets the cost.
        expect(scan!['Rows Removed by Filter'] ?? 0).toBe(depth);
        expect(scan!['Index Cond']).not.toContain('created_at');
      }
    }
  });

  it('shows the row-comparison form bounds a deep page in the same indexes and returns the same pages', async () => {
    const { db } = test;
    const cases: [KeysetFilters, Entry[], string][] = [
      [{}, orderA, WORKSPACE_INDEX],
      [{ variantId: workspaceA.variantIds[0]! }, orderAVariants[0]!, VARIANT_INDEX],
    ];
    for (const [filters, order, indexName] of cases) {
      const run = tieRunBounds(order);
      const positions = [0, 1_000, run.first, run.first + 100, run.last, order.length / 2];
      for (const position of positions) {
        const anchor = anchorAt(order, position);
        const rows = await rowValuePageQuery(
          db,
          workspaceA.workspaceId,
          filters,
          anchor,
          PAGE_SIZE
        );
        const orForm = await readStockHistoryPage(
          db,
          workspaceA.workspaceId,
          filters,
          anchor,
          PAGE_SIZE
        );
        expect(rows.slice(0, PAGE_SIZE).map((row) => row.id)).toEqual(orForm.ids);
      }
      // Keep window filtering equivalent as well, especially for anchors beyond the window.
      const window = {
        ...filters,
        fromMs: LEDGER_BASE_MS + 20_000,
        toMs: LEDGER_BASE_MS + 44_000,
      };
      const windowOrder = await expectedLedgerOrder(db, workspaceA.workspaceId, window);
      for (const anchor of [
        anchorAt(order, 0),
        anchorAt(windowOrder, Math.floor(windowOrder.length / 2)),
        anchorAt(windowOrder, windowOrder.length - 1),
      ]) {
        const rows = await rowValuePageQuery(db, workspaceA.workspaceId, window, anchor, PAGE_SIZE);
        const orForm = await readStockHistoryPage(
          db,
          workspaceA.workspaceId,
          window,
          anchor,
          PAGE_SIZE
        );
        expect(rows.slice(0, PAGE_SIZE).map((row) => row.id)).toEqual(orForm.ids);
      }
      const { root } = await explainRowValuePage(
        db,
        workspaceA.workspaceId,
        filters,
        anchorAt(order, order.length / 2),
        PAGE_SIZE
      );
      const scans = ledgerScans(root);
      expect(scans).toHaveLength(1);
      expect(scans[0]!['Index Name']).toBe(indexName);
      expect(scans[0]!['Index Cond']).toContain('ROW(created_at, id)');
      expect(scans[0]!['Rows Removed by Filter'] ?? 0).toBe(0);
      expect(scans[0]!['Actual Rows']).toBe(PAGE_SIZE + 1);
    }
  });
});

describe('stock history keyset indexes: a fresh database built from every migration', () => {
  let test: TestDatabase;

  beforeAll(async () => {
    test = await createTestDatabase();
  });

  afterAll(async () => {
    await test?.dispose();
  });

  it('creates the two indexes and pages a small synthetic ledger in order', async () => {
    const { db } = test;
    const definitions = await ledgerIndexDefinitions(db);
    // Later migrations may add more indexes; these six must stay.
    expect(Object.keys(definitions)).toEqual(
      expect.arrayContaining([
        'stock_movements_idx_0',
        'stock_movements_idx_1',
        'stock_movements_idx_2',
        'stock_movements_idx_3',
        'stock_movements_key_0',
        'stock_movements_pkey',
      ])
    );
    expect(definitions[WORKSPACE_INDEX]).toContain('(workspace_id, created_at DESC, id DESC)');
    expect(definitions[VARIANT_INDEX]).toContain(
      '(workspace_id, variant_id, created_at DESC, id DESC)'
    );
    const applied = await db.execute<{ count: number }>(
      sql`select count(*)::int as count from drizzle.__drizzle_migrations`
    );
    expect(applied[0]?.count).toBe(journalEntries(FULL_MIGRATIONS_FOLDER).length);

    const first = await seedWorkspaceWithVariants(db, 3);
    const second = await seedWorkspaceWithVariants(db, 1);
    await seedLedgerRows(db, first, 'fresh-A', 3_000);
    await seedLedgerRows(db, second, 'fresh-B', 3_000);
    const order = await expectedLedgerOrder(db, first.workspaceId, {});
    await expectFullWalkMatches(db, first.workspaceId, {}, 100, order);
    const variantOrder = await expectedLedgerOrder(db, first.workspaceId, {
      variantId: first.variantIds[1]!,
    });
    await expectFullWalkMatches(
      db,
      first.workspaceId,
      { variantId: first.variantIds[1]! },
      64,
      variantOrder
    );
  });
});
