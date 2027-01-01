import {
  CUSTOMER_TAG_PAGE_SIZE,
  permissionsForRole,
  WorkspaceRole,
  WorkspaceStatus,
} from '@repo/contracts';
import {
  customers,
  customerTags,
  tags,
  workspaceMembers,
  workspaces,
  type Database,
} from '@repo/database';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import {
  addCustomerTag,
  listCustomerTags,
  listWorkspaceTags,
  removeCustomerTag,
} from '../../../src/modules/customerTags/service';
import type { TagRequestActor } from '../../../src/modules/customerTags/types';
import { decodeTagCursor, encodeTagCursor } from '../../../src/modules/customerTags/utils';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const actor: TagRequestActor = {
  workspaceId: uuid(1),
  memberId: uuid(2),
  userId: uuid(3),
  permissions: permissionsForRole(WorkspaceRole.AGENT),
};
const customerId = uuid(4);
const tag = { id: uuid(5), name: 'ＶＩＰ' };
const member = [{ role: WorkspaceRole.AGENT }];
const workspace = [{ status: WorkspaceStatus.ACTIVE }];
const version = [{ version: 1 }];
const add = { expectedCustomerVersion: 1, tag: { kind: 'existing', tagId: tag.id } };
const named = { expectedCustomerVersion: 1, tag: { kind: 'name', name: ' ＶＩＰ ' } };
const remove = { expectedCustomerVersion: 1 };
type Operation = 'select' | 'insert' | 'update' | 'delete';
type Step = { operation: Operation; rows: unknown[] };
const select = (rows: unknown[]): Step => ({ operation: 'select', rows });
const insert = (rows: unknown[]): Step => ({ operation: 'insert', rows });
const update = (rows: unknown[]): Step => ({ operation: 'update', rows });
const drop = (rows: unknown[]): Step => ({ operation: 'delete', rows });
const writePrefix = [select(workspace), select(member), select(version)];

/** Scripted transaction boundary: real Drizzle table/SQL expressions, deterministic result rows.
 * Actual SQL execution/locking/concurrency belongs to the separately passing real-PG suite. */
function harness(steps: Step[]) {
  const pending = [...steps];
  const calls: {
    operation: Operation;
    table?: unknown;
    joins: unknown[];
    where?: SQL;
    locks: unknown[][];
    values?: unknown;
    conflict?: unknown;
    limit?: number;
  }[] = [];
  function execute(operation: Operation, table?: unknown) {
    const step = pending.shift();
    if (!step || step.operation !== operation) throw new Error(`Unexpected ${operation}`);
    const call: (typeof calls)[number] = { operation, table, joins: [], locks: [] };
    calls.push(call);
    const query: Promise<unknown[]> = Object.assign(Promise.resolve(step.rows), {
      from: jest.fn((from: unknown) => {
        call.table = from;
        return query;
      }),
      innerJoin: jest.fn((joined: unknown) => {
        call.joins.push(joined);
        return query;
      }),
      where: jest.fn((predicate: SQL) => {
        call.where = predicate;
        return query;
      }),
      for: jest.fn((...args: unknown[]) => {
        call.locks.push(args);
        return query;
      }),
      orderBy: jest.fn(() => query),
      limit: jest.fn((limit: number) => {
        call.limit = limit;
        return query;
      }),
      values: jest.fn((values: unknown) => {
        call.values = values;
        return query;
      }),
      set: jest.fn((values: unknown) => {
        call.values = values;
        return query;
      }),
      onConflictDoNothing: jest.fn((conflict: unknown) => {
        call.conflict = conflict;
        return query;
      }),
      returning: jest.fn(() => query),
    });
    return query;
  }
  const tx = {
    select: jest.fn(() => execute('select')),
    insert: jest.fn((table: unknown) => execute('insert', table)),
    update: jest.fn((table: unknown) => execute('update', table)),
    delete: jest.fn((table: unknown) => execute('delete', table)),
  };
  const transaction = jest.fn(async (work: (executor: typeof tx) => Promise<unknown>) => work(tx));
  const db = { transaction } as unknown as Database;
  return { db, calls, tx, transaction, assertConsumed: () => expect(pending).toEqual([]) };
}

const request = (input: unknown = add, id = customerId, side = actor) => ({
  actor: side,
  customerId: id,
  input,
});
function params(predicate: SQL | undefined) {
  if (!predicate) throw new Error('Expected a scoped predicate');
  return new PgDialect().sqlToQuery(predicate);
}
const readOptions = { isolationLevel: 'repeatable read', accessMode: 'read only' };
const publicActor = {
  workspaceId: actor.workspaceId,
  memberId: actor.memberId,
  userId: actor.userId,
};

describe('customer-tag service transaction boundary', () => {
  it.each([
    { ...actor, workspaceId: 'invalid' },
    { ...actor, permissions: [] },
    { ...actor, permissions: ['inbox.read'] as const },
  ])('refuses a malformed or insufficient write claim before querying', async (side) => {
    const h = harness([]);
    await expect(addCustomerTag(h.db, request(add, customerId, side))).rejects.toMatchObject({
      kind: 'forbidden',
    });
    expect(h.calls).toEqual([]);
  });

  it.each([{ rows: [] }, { rows: [{ status: WorkspaceStatus.DELETING }] }])(
    'refuses an absent or inactive workspace before locking membership',
    async ({ rows }) => {
      const h = harness([select(rows)]);
      await expect(addCustomerTag(h.db, request())).rejects.toMatchObject({ kind: 'forbidden' });
      expect(h.calls.map((call) => call.table)).toEqual([workspaces]);
      expect(h.calls[0]?.locks).toEqual([['share']]);
      h.assertConsumed();
    }
  );

  it.each([{ rows: [] }, { rows: [{ role: 'invalid' }] }])(
    'refuses an absent or unrecognized current member after the workspace lock',
    async ({ rows }) => {
      const h = harness([select(workspace), select(rows)]);
      await expect(addCustomerTag(h.db, request())).rejects.toMatchObject({ kind: 'forbidden' });
      expect(h.calls.map((call) => call.table)).toEqual([workspaces, workspaceMembers]);
      expect(h.calls[1]?.locks).toEqual([['share', { of: workspaceMembers }]]);
      const predicate = params(h.calls[1]?.where);
      expect(predicate.params).toEqual([
        actor.workspaceId,
        actor.memberId,
        actor.userId,
        WorkspaceStatus.ACTIVE,
      ]);
      expect(predicate.sql).toContain('"workspace_members"."removed_at" is null');
      h.assertConsumed();
    }
  );

  it('rejects malformed input and removal id before opening a transaction', async () => {
    const h = harness([]);
    await expect(
      addCustomerTag(h.db, request({ expectedCustomerVersion: 0, tag: add.tag }))
    ).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    await expect(removeCustomerTag(h.db, request(remove), 'invalid')).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    await expect(removeCustomerTag(h.db, request({}), tag.id)).rejects.toMatchObject({
      kind: 'validation_failed',
    });
    expect(h.transaction).not.toHaveBeenCalled();
  });

  it('rejects malformed and missing/erased customer ids before tag lookup', async () => {
    const malformed = harness([select(workspace), select(member)]);
    await expect(addCustomerTag(malformed.db, request(add, 'invalid'))).rejects.toMatchObject({
      kind: 'not_found',
    });
    malformed.assertConsumed();
    const missing = harness([select(workspace), select(member), select([])]);
    await expect(addCustomerTag(missing.db, request())).rejects.toMatchObject({
      kind: 'not_found',
    });
    expect(missing.calls[2]?.locks).toEqual([['no key update']]);
    const predicate = params(missing.calls[2]?.where);
    expect(predicate.params).toEqual([actor.workspaceId, customerId]);
    expect(predicate.sql).toContain('"customers"."erased_at" is null');
    missing.assertConsumed();
  });

  it('rejects a stale add and remove before resolving/creating/deleting tags', async () => {
    for (const operation of ['add', 'remove']) {
      const h = harness([select(workspace), select(member), select([{ version: 2 }])]);
      const pending =
        operation === 'add'
          ? addCustomerTag(h.db, request(named))
          : removeCustomerTag(h.db, request(remove), tag.id);
      await expect(pending).rejects.toMatchObject({ kind: 'version_conflict' });
      expect(h.calls.map((call) => call.table)).toEqual([workspaces, workspaceMembers, customers]);
      h.assertConsumed();
    }
  });

  it('links the exact scoped existing tag under the actor and advances the same customer CAS', async () => {
    const h = harness([
      ...writePrefix,
      select([tag]),
      insert([{ tagId: tag.id }]),
      update([{ version: 2 }]),
    ]);
    expect(await addCustomerTag(h.db, request())).toEqual({
      actor: publicActor,
      customerId,
      customerVersion: 2,
      tag,
      state: 'linked',
      changed: true,
    });
    expect(h.calls.map((call) => call.table)).toEqual([
      workspaces,
      workspaceMembers,
      customers,
      tags,
      customerTags,
      customers,
    ]);
    expect(params(h.calls[3]?.where).params).toEqual([actor.workspaceId, tag.id]);
    expect(h.calls[4]?.values).toEqual({
      workspaceId: actor.workspaceId,
      customerId,
      tagId: tag.id,
      createdByMemberId: actor.memberId,
    });
    expect(params(h.calls[5]?.where).params).toEqual([actor.workspaceId, customerId, 1]);
    expect(params(h.calls[5]?.where).sql).toContain('"customers"."erased_at" is null');
    h.assertConsumed();
  });

  it('returns a current no-op without bumping the revision and rejects a foreign tag', async () => {
    const h = harness([...writePrefix, select([tag]), insert([])]);
    expect(await addCustomerTag(h.db, request())).toMatchObject({
      customerVersion: 1,
      changed: false,
    });
    expect(h.tx.update).not.toHaveBeenCalled();
    h.assertConsumed();
    const absent = harness([...writePrefix, select([])]);
    await expect(addCustomerTag(absent.db, request())).rejects.toMatchObject({ kind: 'not_found' });
    expect(absent.tx.insert).not.toHaveBeenCalled();
    absent.assertConsumed();
  });

  it('creates canonical names, or reuses the conflicting workspace tag by its scoped key', async () => {
    const created = harness([
      ...writePrefix,
      insert([tag]),
      insert([{ tagId: tag.id }]),
      update([{ version: 2 }]),
    ]);
    expect(await addCustomerTag(created.db, request(named))).toMatchObject({ tag, changed: true });
    expect(created.calls[3]?.values).toEqual({
      workspaceId: actor.workspaceId,
      name: 'ＶＩＰ',
      nameKey: 'vip',
    });
    expect(created.calls[3]?.conflict).toEqual({ target: [tags.workspaceId, tags.nameKey] });
    created.assertConsumed();
    const reused = harness([...writePrefix, insert([]), select([tag]), insert([])]);
    expect(await addCustomerTag(reused.db, request(named))).toMatchObject({
      tag,
      changed: false,
      customerVersion: 1,
    });
    expect(params(reused.calls[4]?.where).params).toEqual([actor.workspaceId, 'vip']);
    reused.assertConsumed();
    const disappeared = harness([...writePrefix, insert([]), select([])]);
    await expect(addCustomerTag(disappeared.db, request(named))).rejects.toMatchObject({
      kind: 'version_conflict',
    });
    disappeared.assertConsumed();
  });

  it('removes only the scoped association, or returns no-op without modifying the workspace tag', async () => {
    const h = harness([
      ...writePrefix,
      select([tag]),
      drop([{ tagId: tag.id }]),
      update([{ version: 2 }]),
    ]);
    expect(await removeCustomerTag(h.db, request(remove), tag.id)).toEqual({
      actor: publicActor,
      customerId,
      tag,
      state: 'unlinked',
      changed: true,
      customerVersion: 2,
    });
    expect(h.calls[4]?.table).toBe(customerTags);
    expect(params(h.calls[4]?.where).params).toEqual([actor.workspaceId, customerId, tag.id]);
    h.assertConsumed();
    const noop = harness([...writePrefix, select([tag]), drop([])]);
    expect(await removeCustomerTag(noop.db, request(remove), tag.id)).toMatchObject({
      changed: false,
      customerVersion: 1,
    });
    expect(noop.tx.update).not.toHaveBeenCalled();
    noop.assertConsumed();
  });

  it('never reports a mutation success if the final customer CAS returned no row', async () => {
    const addFailure = harness([
      ...writePrefix,
      select([tag]),
      insert([{ tagId: tag.id }]),
      update([]),
    ]);
    await expect(addCustomerTag(addFailure.db, request())).rejects.toMatchObject({
      kind: 'version_conflict',
    });
    addFailure.assertConsumed();
    const removeFailure = harness([
      ...writePrefix,
      select([tag]),
      drop([{ tagId: tag.id }]),
      update([]),
    ]);
    await expect(
      removeCustomerTag(removeFailure.db, request(remove), tag.id)
    ).rejects.toMatchObject({ kind: 'version_conflict' });
    removeFailure.assertConsumed();
  });

  it('reads bounded workspace suggestions in one read-only repeatable snapshot', async () => {
    const rows = Array.from({ length: CUSTOMER_TAG_PAGE_SIZE + 1 }, (_, i) => ({
      id: uuid(100 + i),
      name: `TEST-ONLY ${i}`,
    }));
    const h = harness([select(member), select(rows)]);
    const result = await listWorkspaceTags(h.db, { actor });
    expect(result.actor).toEqual(publicActor);
    expect(result.items).toEqual(rows.slice(0, CUSTOMER_TAG_PAGE_SIZE));
    expect(decodeTagCursor(result.nextCursor!, actor, null, null)?.tagId).toBe(
      rows[CUSTOMER_TAG_PAGE_SIZE - 1]?.id
    );
    expect(h.calls[0]?.locks).toEqual([]);
    expect(h.calls[1]?.limit).toBe(CUSTOMER_TAG_PAGE_SIZE + 1);
    expect(h.transaction).toHaveBeenCalledWith(expect.any(Function), readOptions);
    h.assertConsumed();
    const last = harness([select(member), select([rows[CUSTOMER_TAG_PAGE_SIZE]])]);
    expect(await listWorkspaceTags(last.db, { actor, cursor: result.nextCursor! })).toMatchObject({
      nextCursor: null,
    });
    expect(params(last.calls[1]?.where).params).toEqual([
      actor.workspaceId,
      rows[CUSTOMER_TAG_PAGE_SIZE - 1]?.id,
    ]);
    last.assertConsumed();
  });

  it('binds assigned pages and their opaque cursor to the customer version', async () => {
    const rows = Array.from({ length: CUSTOMER_TAG_PAGE_SIZE + 1 }, (_, i) => ({
      id: uuid(100 + i),
      name: `TEST-ONLY ${i}`,
    }));
    const h = harness([select(member), select(version), select(rows)]);
    const result = await listCustomerTags(h.db, { actor, customerId });
    expect(result.items).toEqual(rows.slice(0, CUSTOMER_TAG_PAGE_SIZE));
    expect(result.nextCursor).toBe(
      encodeTagCursor(actor, customerId, 1, rows[CUSTOMER_TAG_PAGE_SIZE - 1]!.id)
    );
    expect(h.calls[2]?.table).toBe(customerTags);
    expect(h.calls[2]?.joins).toEqual([tags]);
    expect(h.transaction).toHaveBeenCalledWith(expect.any(Function), readOptions);
    h.assertConsumed();
    const last = harness([select(member), select(version), select([])]);
    expect(
      await listCustomerTags(last.db, { actor, customerId, cursor: result.nextCursor! })
    ).toMatchObject({
      items: [],
      customerVersion: 1,
      nextCursor: null,
    });
    expect(params(last.calls[2]?.where).params).toEqual([
      actor.workspaceId,
      customerId,
      rows[CUSTOMER_TAG_PAGE_SIZE - 1]?.id,
    ]);
    last.assertConsumed();
    const stale = harness([select(member), select([{ version: 2 }])]);
    await expect(
      listCustomerTags(stale.db, { actor, customerId, cursor: result.nextCursor! })
    ).rejects.toMatchObject({ kind: 'version_conflict' });
    stale.assertConsumed();
  });
});
