import { CUSTOMER_SEGMENT_PAGE_SIZE, CUSTOMER_SEGMENT_TAG_PAGE_SIZE } from '@repo/contracts';
import { createDatabase, type Database } from '@repo/database';

import { CustomerSegmentError } from '../../../src/modules/customerSegments/errors';
import {
  listCustomerSegmentTags,
  searchCustomerSegment,
} from '../../../src/modules/customerSegments/segments';
import { encodeSegmentCursor, encodeTagCursor } from '../../../src/modules/customerSegments/utils';

const WORKSPACE_ID = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
const MEMBER_ID = '8a1d2c3b-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const TAG_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_TAG_ID = '44444444-4444-4444-8444-444444444444';
const CUSTOMER_ID = '33333333-3333-4333-8333-333333333333';
const caller = {
  workspaceId: WORKSPACE_ID,
  memberId: MEMBER_ID,
  userId: USER_ID,
  permissions: ['inbox.read'] as const,
};
const AGENT_ROW = [{ role: 'agent' }];

type Recorded = { sql: string; params: unknown[] };

/**
 * A database whose transaction hands the service real Drizzle query builders but never touches a network: each
 * awaited query is recorded (its SQL text and parameters) and answered from the queued canned rows, so the
 * exact statements the service would send can be checked without a database.
 */
function recordingDatabase(results: unknown[][]) {
  const { db: real, close } = createDatabase('postgres://test:test@127.0.0.1:1/none');
  const statements: Recorded[] = [];
  const transactionOptions: unknown[] = [];
  const queue = [...results];
  const wrap = <T extends object>(builder: T): T =>
    new Proxy(builder, {
      get(target, key, receiver) {
        if (key === 'then') {
          return (resolve: (rows: unknown) => void) => {
            statements.push((target as unknown as { toSQL: () => Recorded }).toSQL());
            resolve(queue.shift() ?? []);
          };
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function'
          ? (...args: unknown[]) => {
              const next = value.apply(target, args);
              return next === target ? receiver : wrap(next);
            }
          : value;
      },
    });
  const tx = {
    select: (...args: unknown[]) => wrap((real.select as (...a: unknown[]) => object)(...args)),
  };
  const db = {
    transaction: jest.fn(async (work: (transaction: typeof tx) => unknown, options: unknown) => {
      transactionOptions.push(options);
      return work(tx);
    }),
  } as unknown as Database;
  return { db, statements, transactionOptions, close, opened: () => transactionOptions.length };
}

const member = { customerId: CUSTOMER_ID, displayName: 'TEST-ONLY Alice', phoneLast4: '0100' };

describe('searchCustomerSegment statements', () => {
  it('reads count and page in one repeatable-read, read-only snapshot, scoped on both joined tables', async () => {
    const harness = recordingDatabase([
      AGENT_ROW,
      [{ tagId: TAG_ID, name: 'TEST-ONLY VIP' }],
      [{ matchingCount: 1 }],
      [member],
    ]);
    const page = await searchCustomerSegment(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID.toUpperCase(), search: 'alice' },
    });
    expect(page).toEqual({
      tag: { tagId: TAG_ID, name: 'TEST-ONLY VIP' },
      matchingCount: 1,
      items: [member],
      nextCursor: null,
    });
    expect(harness.transactionOptions).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    ]);
    expect(harness.statements).toHaveLength(4);
    const [membership, tag, count, rows] = harness.statements;
    expect(membership!.params).toEqual(expect.arrayContaining([WORKSPACE_ID, MEMBER_ID, USER_ID]));
    expect(tag!.params).toEqual([WORKSPACE_ID, TAG_ID]);
    for (const statement of [count!, rows!]) {
      expect(statement.sql).toContain('"customers"."erased_at" is null');
      expect(statement.sql).toContain(
        '"customers"."workspace_id" = "customer_tags"."workspace_id"'
      );
      expect(statement.sql).toContain('"customers"."id" = "customer_tags"."customer_id"');
      expect(statement.sql).toContain('"customer_tags"."workspace_id" = $');
      expect(statement.sql).toContain('"customer_tags"."tag_id" = $');
      expect(statement.params).toEqual(expect.arrayContaining([WORKSPACE_ID, TAG_ID, '%alice%']));
    }
    expect(count!.sql).toContain('count(*)');
    expect(count!.sql).not.toContain('limit');
    expect(rows!.sql).toContain('order by "customers"."display_name" asc, "customers"."id" asc');
    expect(rows!.params).toContain(CUSTOMER_SEGMENT_PAGE_SIZE + 1);
    await harness.close();
  });

  it('reads no order, payment, balance or contact columns', async () => {
    const harness = recordingDatabase([
      AGENT_ROW,
      [{ tagId: TAG_ID, name: 'TEST-ONLY VIP' }],
      [{ matchingCount: 0 }],
      [],
    ]);
    await searchCustomerSegment(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID },
    });
    const text = harness.statements.map((statement) => statement.sql).join('\n');
    for (const forbidden of [
      '"orders"',
      'total',
      'balance',
      'payment',
      '"email"',
      'locationLabel',
    ]) {
      expect(text).not.toContain(forbidden);
    }
    expect(text).toContain('right("customers"."phone_e164", 4)');
    await harness.close();
  });

  it('passes a stored leading U+FEFF through the keyset position unchanged', async () => {
    const harness = recordingDatabase([
      AGENT_ROW,
      [{ tagId: TAG_ID, name: 'TEST-ONLY VIP' }],
      [{ matchingCount: 2 }],
      [],
    ]);
    const name = '\uFEFFAlice';
    const cursor = encodeSegmentCursor({ ...caller, tagId: TAG_ID }, name, CUSTOMER_ID);
    await searchCustomerSegment(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID, cursor },
    });
    expect(harness.statements[3]!.params).toContain(name);
    await harness.close();
  });

  it('applies the keyset position from a cursor bound to this tag', async () => {
    const harness = recordingDatabase([
      AGENT_ROW,
      [{ tagId: TAG_ID, name: 'TEST-ONLY VIP' }],
      [{ matchingCount: 5 }],
      [member],
    ]);
    const cursor = encodeSegmentCursor(
      { ...caller, tagId: TAG_ID },
      'TEST-ONLY 😀😀😀',
      CUSTOMER_ID
    );
    await searchCustomerSegment(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID, cursor },
    });
    const rows = harness.statements[3]!;
    expect(rows.sql).toContain('("customers"."display_name", "customers"."id") > ($');
    expect(rows.params).toEqual(expect.arrayContaining(['TEST-ONLY 😀😀😀', CUSTOMER_ID]));
    expect(harness.statements[2]!.sql).not.toContain(
      '"customers"."display_name", "customers"."id") >'
    );
    await harness.close();
  });

  it('emits a next cursor bound to the tag only when a further row exists', async () => {
    const full = Array.from({ length: CUSTOMER_SEGMENT_PAGE_SIZE + 1 }, (_, index) => ({
      ...member,
      customerId: `${String(index).padStart(8, '0')}-3333-4333-8333-333333333333`,
    }));
    const harness = recordingDatabase([
      AGENT_ROW,
      [{ tagId: TAG_ID, name: 'TEST-ONLY VIP' }],
      [{ matchingCount: full.length }],
      full,
    ]);
    const page = await searchCustomerSegment(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID },
    });
    expect(page.items).toHaveLength(CUSTOMER_SEGMENT_PAGE_SIZE);
    expect(page.nextCursor).toBe(
      encodeSegmentCursor(
        { ...caller, tagId: TAG_ID },
        'TEST-ONLY Alice',
        full[CUSTOMER_SEGMENT_PAGE_SIZE - 1]!.customerId
      )
    );
    await harness.close();
  });

  it('refuses before opening a transaction when the claim, body or cursor is unusable', async () => {
    const harness = recordingDatabase([]);
    const refusals: [Parameters<typeof searchCustomerSegment>[1], string][] = [
      [{ ...caller, body: { expectedMemberId: OTHER_TAG_ID, tagId: TAG_ID } }, 'forbidden'],
      [
        { ...caller, permissions: [], body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID } },
        'forbidden',
      ],
      [
        { ...caller, workspaceId: 'nope', body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID } },
        'forbidden',
      ],
      [{ ...caller, body: { expectedMemberId: MEMBER_ID, tagId: 'nope' } }, 'validation_failed'],
      [
        { ...caller, body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID, cursor: 'AAAA' } },
        'validation_failed',
      ],
      [
        {
          ...caller,
          body: {
            expectedMemberId: MEMBER_ID,
            tagId: OTHER_TAG_ID,
            cursor: encodeSegmentCursor({ ...caller, tagId: TAG_ID }, 'x', CUSTOMER_ID),
          },
        },
        'validation_failed',
      ],
    ];
    for (const [request, kind] of refusals) {
      await expect(searchCustomerSegment(harness.db, request)).rejects.toMatchObject({
        name: 'CustomerSegmentError',
        kind,
      });
    }
    expect(harness.opened()).toBe(0);
    await harness.close();
  });

  it('refuses a missing live member and a tag outside the workspace without reading customers', async () => {
    const gone = recordingDatabase([[]]);
    await expect(
      searchCustomerSegment(gone.db, {
        ...caller,
        body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID },
      })
    ).rejects.toEqual(new CustomerSegmentError('forbidden'));
    expect(gone.statements).toHaveLength(1);
    await gone.close();

    const missingTag = recordingDatabase([AGENT_ROW, []]);
    await expect(
      searchCustomerSegment(missingTag.db, {
        ...caller,
        body: { expectedMemberId: MEMBER_ID, tagId: TAG_ID },
      })
    ).rejects.toEqual(new CustomerSegmentError('not_found'));
    expect(missingTag.statements).toHaveLength(2);
    await missingTag.close();
  });
});

describe('listCustomerSegmentTags statements', () => {
  it('counts only current customers, scoped to the workspace and the listed tags, in one snapshot', async () => {
    const harness = recordingDatabase([
      AGENT_ROW,
      [
        { tagId: TAG_ID, name: 'TEST-ONLY VIP' },
        { tagId: OTHER_TAG_ID, name: 'TEST-ONLY Zero' },
      ],
      [{ tagId: TAG_ID, customerCount: 3 }],
    ]);
    const page = await listCustomerSegmentTags(harness.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID },
    });
    expect(page).toEqual({
      items: [
        { tagId: TAG_ID, name: 'TEST-ONLY VIP', customerCount: 3 },
        { tagId: OTHER_TAG_ID, name: 'TEST-ONLY Zero', customerCount: 0 },
      ],
      nextCursor: null,
    });
    expect(harness.transactionOptions).toEqual([
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    ]);
    const [, tagRows, counts] = harness.statements;
    expect(tagRows!.sql).toContain('"tags"."workspace_id" = $');
    expect(tagRows!.sql).toContain('order by "tags"."name" asc, "tags"."id" asc');
    expect(tagRows!.params).toContain(CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 1);
    expect(counts!.sql).toContain('"customers"."erased_at" is null');
    expect(counts!.sql).toContain('"customer_tags"."tag_id" in ($');
    expect(counts!.sql).toContain('group by "customer_tags"."tag_id"');
    expect(counts!.params).toEqual(expect.arrayContaining([WORKSPACE_ID, TAG_ID, OTHER_TAG_ID]));
    await harness.close();
  });

  it('skips the count query for an empty page and emits a cursor only past a full page', async () => {
    const empty = recordingDatabase([AGENT_ROW, []]);
    await expect(
      listCustomerSegmentTags(empty.db, { ...caller, body: { expectedMemberId: MEMBER_ID } })
    ).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(empty.statements).toHaveLength(2);
    await empty.close();

    const rows = Array.from({ length: CUSTOMER_SEGMENT_TAG_PAGE_SIZE + 1 }, (_, index) => ({
      tagId: `${String(index).padStart(8, '0')}-2222-4222-8222-222222222222`,
      name: `TEST-ONLY 🏷️ ${index}`,
    }));
    const full = recordingDatabase([AGENT_ROW, rows, []]);
    const page = await listCustomerSegmentTags(full.db, {
      ...caller,
      body: { expectedMemberId: MEMBER_ID },
    });
    expect(page.items).toHaveLength(CUSTOMER_SEGMENT_TAG_PAGE_SIZE);
    const last = rows[CUSTOMER_SEGMENT_TAG_PAGE_SIZE - 1]!;
    expect(page.nextCursor).toBe(encodeTagCursor(caller, last.name, last.tagId));
    await full.close();
  });

  it('applies a tag cursor as a keyset position and refuses an unusable one before any transaction', async () => {
    const harness = recordingDatabase([AGENT_ROW, []]);
    await listCustomerSegmentTags(harness.db, {
      ...caller,
      body: {
        expectedMemberId: MEMBER_ID,
        cursor: encodeTagCursor(caller, 'TEST-ONLY 🏷️', TAG_ID),
      },
    });
    expect(harness.statements[1]!.sql).toContain('("tags"."name", "tags"."id") > ($');
    expect(harness.statements[1]!.params).toEqual(expect.arrayContaining(['TEST-ONLY 🏷️', TAG_ID]));
    await harness.close();

    const refused = recordingDatabase([]);
    await expect(
      listCustomerSegmentTags(refused.db, {
        ...caller,
        body: { expectedMemberId: MEMBER_ID, cursor: 'AAAA' },
      })
    ).rejects.toMatchObject({ kind: 'validation_failed' });
    await expect(
      listCustomerSegmentTags(refused.db, { ...caller, body: { expectedMemberId: OTHER_TAG_ID } })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(
      listCustomerSegmentTags(refused.db, {
        ...caller,
        permissions: [],
        body: { expectedMemberId: MEMBER_ID },
      })
    ).rejects.toMatchObject({ kind: 'forbidden' });
    expect(refused.opened()).toBe(0);
    await refused.close();
  });
});
