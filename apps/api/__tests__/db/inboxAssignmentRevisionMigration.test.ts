import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { inboxConversations } from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { addConversation, addMember } from '../utils/assignmentFixtures';
import { inboxTenant } from '../utils/inboxFixtures';
import { PG_ERROR_CODES, rejectedPg } from '../utils/pgError';
import {
  FULL_MIGRATIONS_FOLDER,
  createTestDatabase,
  type TestDatabase,
} from '../utils/testDatabase';

const PREVIOUS_MIGRATION_IDX = 22;
const PREVIOUS_MIGRATION_TAG = '0022_stock_history_keyset_indexes';
const CANDIDATE_MIGRATION_IDX = 23;
const CANDIDATE_MIGRATION_TAG = '0023_inbox_assignment_revision';
const CANDIDATE_MIGRATION_WHEN = 1798664071624;
const NEGATIVE_REVISION_CONSTRAINT = 'inbox_conversations_assignment_revision_valid';
const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
const CHANNEL_ID = '00000000-0000-4000-8000-0000000000d1';
const FIRST_MEMBER_ID = '00000000-0000-4000-8000-0000000000c1';
const SECOND_MEMBER_ID = '00000000-0000-4000-8000-0000000000c2';

// Builds the uuid of synthetic contact 'e' or conversation 'f' number `suffix`; its last four characters name it.
function syntheticId(kind: 'e' | 'f', suffix: number) {
  return `00000000-0000-4000-8000-00000000${kind}${String(suffix).padStart(3, '0')}`;
}

type JournalEntry = { idx: number; when: number; tag: string };
type CopiedMigrations = { folder: string; entries: JournalEntry[] };

// Copies the migrations folder keeping only migrations up to and including `lastIdx`, so a later one can never be applied.
function copyMigrationsThrough(lastIdx: number): CopiedMigrations {
  const folder = mkdtempSync(path.join(tmpdir(), 'sd-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = path.join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] };
  journal.entries = journal.entries.filter((entry) => entry.idx <= lastIdx);
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  // Drops the SQL and snapshot files of every later migration, named by their four-digit prefix.
  const dropLater = (directory: string) => {
    for (const file of readdirSync(directory)) {
      const prefix = /^(\d{4})_/.exec(file)?.[1];
      if (prefix && Number(prefix) > lastIdx) rmSync(path.join(directory, file));
    }
  };
  dropLater(folder);
  dropLater(path.join(folder, 'meta'));
  expect(journal.entries.at(-1)?.idx).toBe(lastIdx);
  return { folder, entries: journal.entries };
}

// Reads the id and parent id of one copied migration's snapshot.
function readSnapshotIds(folder: string, idx: number) {
  const name = `${String(idx).padStart(4, '0')}_snapshot.json`;
  return JSON.parse(readFileSync(path.join(folder, 'meta', name), 'utf8')) as {
    id: string;
    prevId: string;
  };
}

// Inserts a conversation with a negative revision for a fresh contact and returns the violated SQLSTATE and constraint.
async function rejectedNegativeRevisionInsert(
  db: TestDatabase['db'],
  workspaceId: string,
  channelId: string
) {
  const [contact] = await db.execute<{ id: string }>(
    sql`insert into inbox_contacts (workspace_id, channel_id, identity_ref) values (${workspaceId}, ${channelId}, ${`negative-${Math.random()}`}) returning id`
  );
  return rejectedPg(
    db.execute(sql`
      insert into inbox_conversations (workspace_id, channel_id, contact_id, sort_at, assignment_revision)
      values (${workspaceId}, ${channelId}, ${contact!.id}, now(), -1)
    `)
  );
}

describe('migration 0023: conversation assignment revision', () => {
  let test: TestDatabase;
  let candidate: CopiedMigrations;
  beforeAll(async () => {
    candidate = copyMigrationsThrough(CANDIDATE_MIGRATION_IDX);
    test = await createTestDatabase(candidate.folder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(candidate.folder, { recursive: true, force: true });
  });

  // One synthetic conversation and two members to move it between.
  async function fixture() {
    const { db } = test;
    const { workspaceId, channelId } = await inboxTenant(db);
    const conversationId = await addConversation(db, workspaceId, channelId);
    const first = await addMember(db, workspaceId);
    const second = await addMember(db, workspaceId);
    const read = async () => {
      const [row] = await db
        .select({
          assigneeMemberId: inboxConversations.assigneeMemberId,
          assignmentRevision: inboxConversations.assignmentRevision,
          version: inboxConversations.version,
        })
        .from(inboxConversations)
        .where(eq(inboxConversations.id, conversationId));
      return row!;
    };
    const update = (values: Partial<typeof inboxConversations.$inferInsert>) =>
      db.update(inboxConversations).set(values).where(eq(inboxConversations.id, conversationId));
    return { db, workspaceId, channelId, conversationId, first, second, read, update };
  }

  it('starts every conversation at revision zero', async () => {
    const { read } = await fixture();
    expect(await read()).toMatchObject({ assigneeMemberId: null, assignmentRevision: 0 });
  });

  it('moves by exactly one for each change of assignee and for nothing else', async () => {
    const { read, update, first, second } = await fixture();
    await update({ assigneeMemberId: first });
    expect((await read()).assignmentRevision).toBe(1);
    // The same assignee, a priority change and a version bump are not assignment changes.
    await update({ assigneeMemberId: first, priority: 'high', version: 9 });
    expect((await read()).assignmentRevision).toBe(1);
    await update({ assigneeMemberId: second });
    await update({ assigneeMemberId: first });
    await update({ assigneeMemberId: null });
    expect((await read()).assignmentRevision).toBe(4);
  });

  it('cannot be set directly by any writer', async () => {
    const { read, update, first } = await fixture();
    await update({ assignmentRevision: 50 });
    expect((await read()).assignmentRevision).toBe(0);
    await update({ assigneeMemberId: first, assignmentRevision: 50 });
    expect((await read()).assignmentRevision).toBe(1);
    await update({ assignmentRevision: 0 });
    expect((await read()).assignmentRevision).toBe(1);
  });

  it('stays unchanged when a customer message arrives', async () => {
    const { db, read, update, first, workspaceId, channelId } = await fixture();
    await update({ assigneeMemberId: first });
    const before = await read();
    await addConversation(db, workspaceId, channelId, '919000000001');
    const after = await read();
    expect(after.assignmentRevision).toBe(before.assignmentRevision);
    expect(after.version).toBeGreaterThan(before.version);
  });

  it('rejects a negative revision on insert with exactly the revision check', async () => {
    const { db, workspaceId, channelId } = await fixture();
    expect(await rejectedNegativeRevisionInsert(db, workspaceId, channelId)).toEqual({
      code: PG_ERROR_CODES.CHECK_VIOLATION,
      constraint: NEGATIVE_REVISION_CONSTRAINT,
    });
  });
});

describe('upgrading 0022 to 0023 (conversation assignment revision) with persisted rows', () => {
  let test: TestDatabase;
  let previous: CopiedMigrations;
  let candidate: CopiedMigrations;

  beforeAll(async () => {
    previous = copyMigrationsThrough(PREVIOUS_MIGRATION_IDX);
    candidate = copyMigrationsThrough(CANDIDATE_MIGRATION_IDX);
    expect(previous.entries.at(-1)?.tag).toBe(PREVIOUS_MIGRATION_TAG);
    test = await createTestDatabase(previous.folder);
  });
  afterAll(async () => {
    await test?.dispose();
    rmSync(previous.folder, { recursive: true, force: true });
    rmSync(candidate.folder, { recursive: true, force: true });
  });

  // Reads every applied migration row, in application order.
  async function appliedMigrations() {
    const rows = await test.db.execute<{ id: number; hash: string; created_at: string }>(
      sql`select id, hash, created_at from drizzle.__drizzle_migrations order by id`
    );
    return rows.map((row) => ({
      id: Number(row.id),
      hash: row.hash,
      createdAt: Number(row.created_at),
    }));
  }

  // Reads every column but the new one as text, so an unchanged row can be compared before and after.
  async function fingerprint() {
    const rows = await test.db.execute<{ fingerprint: string }>(
      sql`select md5(string_agg((to_jsonb(c) - 'assignment_revision')::text, '|' order by id)) as fingerprint from inbox_conversations c`
    );
    return rows[0]!.fingerprint;
  }

  // Reads each conversation's revision keyed by its suffix.
  async function revisions() {
    const rows = await test.db.execute<{ id: string; revision: number }>(
      sql`select right(id::text, 4) as id, assignment_revision as revision from inbox_conversations order by id`
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.revision]));
  }

  it('backfills rows written by 0022 SQL to zero, leaves every other column alone and keeps old writers working', async () => {
    const { db } = test;
    // Old writers: none of these statements names assignment_revision, as no 0022 code could.
    await db.execute(
      sql.raw(`
      insert into billing_accounts (id, currency) values ('00000000-0000-4000-8000-0000000000b1','INR');
      insert into users (id, name, email, username) values
        ('00000000-0000-4000-8000-0000000000a1','Owner One','owner@example.test','ownerone'),
        ('00000000-0000-4000-8000-0000000000a2','Agent Two','agent@example.test','agenttwo');
      insert into workspaces (id, name, billing_account_id) values ('${WORKSPACE_ID}','Upgrade WS','00000000-0000-4000-8000-0000000000b1');
      insert into workspace_members (id, workspace_id, user_id, role, display_name) values
        ('${FIRST_MEMBER_ID}','${WORKSPACE_ID}','00000000-0000-4000-8000-0000000000a1','owner','Owner One'),
        ('${SECOND_MEMBER_ID}','${WORKSPACE_ID}','00000000-0000-4000-8000-0000000000a2','agent','Agent Two');
      insert into inbox_channels (id, workspace_id, type, provider_identity_ref, display_name)
        values ('${CHANNEL_ID}','${WORKSPACE_ID}','whatsapp','synthetic-ref-1','Synthetic WA');
      insert into inbox_contacts (id, workspace_id, channel_id, identity_ref)
        select ('00000000-0000-4000-8000-00000000e' || lpad(g::text, 3, '0'))::uuid, '${WORKSPACE_ID}', '${CHANNEL_ID}', 'synthetic-contact-' || g
        from generate_series(1, 6) g;
      insert into inbox_conversations (id, workspace_id, channel_id, contact_id, status, assignee_member_id, sort_at) values
        ('${syntheticId('f', 1)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 1)}','open',null,'2026-01-01T00:00:00Z'),
        ('${syntheticId('f', 2)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 2)}','resolved',null,'2026-01-02T00:00:00Z'),
        ('${syntheticId('f', 3)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 3)}','open','${FIRST_MEMBER_ID}','2026-01-03T00:00:00Z'),
        ('${syntheticId('f', 4)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 4)}','pending','${SECOND_MEMBER_ID}','2026-01-04T00:00:00Z');
      update inbox_conversations set assignee_member_id='${SECOND_MEMBER_ID}' where id='${syntheticId('f', 1)}';
      update inbox_conversations set assignee_member_id='${FIRST_MEMBER_ID}', version=version+1 where id='${syntheticId('f', 4)}';
      update inbox_conversations set assignee_member_id=null where id='${syntheticId('f', 3)}';
      update inbox_conversations set status='open', priority='high', labels=array['vip'] where id='${syntheticId('f', 2)}';
      update inbox_conversations set sort_at=now(), last_incoming_seq=7, last_message_preview='hi', last_message_direction='incoming',
        last_message_kind='text', needs_action_auto=true, needs_action=true, needs_action_reason='customer_waiting'
        where id='${syntheticId('f', 1)}';
    `)
    );
    const before = await fingerprint();
    const appliedBefore = await appliedMigrations();
    expect(appliedBefore).toHaveLength(PREVIOUS_MIGRATION_IDX + 1);

    await migrate(db, { migrationsFolder: candidate.folder });

    // Exactly one new row was applied, and it is migration 0023 at its journal index, timestamp and file hash.
    const applied = await appliedMigrations();
    expect(applied).toHaveLength(CANDIDATE_MIGRATION_IDX + 1);
    expect(applied.slice(0, PREVIOUS_MIGRATION_IDX + 1)).toEqual(appliedBefore);
    const [entry] = candidate.entries.slice(-1);
    expect(entry).toMatchObject({ idx: CANDIDATE_MIGRATION_IDX, tag: CANDIDATE_MIGRATION_TAG });
    expect(entry!.when).toBe(CANDIDATE_MIGRATION_WHEN);
    expect(applied.at(-1)).toEqual({
      id: CANDIDATE_MIGRATION_IDX + 1,
      hash: createHash('sha256')
        .update(readFileSync(path.join(candidate.folder, `${CANDIDATE_MIGRATION_TAG}.sql`), 'utf8'))
        .digest('hex'),
      createdAt: CANDIDATE_MIGRATION_WHEN,
    });

    // The whole chain is intact: contiguous rows, each at its journal timestamp and file hash, strictly increasing in time.
    applied.forEach((row, position) => {
      const journalEntry = candidate.entries[position]!;
      expect(row.id).toBe(position + 1);
      expect(journalEntry.idx).toBe(position);
      expect(journalEntry.tag.startsWith(String(position).padStart(4, '0') + '_')).toBe(true);
      expect(row.createdAt).toBe(journalEntry.when);
      expect(row.hash).toBe(
        createHash('sha256')
          .update(readFileSync(path.join(candidate.folder, `${journalEntry.tag}.sql`), 'utf8'))
          .digest('hex')
      );
      if (position > 0) expect(row.createdAt).toBeGreaterThan(applied[position - 1]!.createdAt);
    });
    for (let idx = 1; idx <= CANDIDATE_MIGRATION_IDX; idx += 1) {
      expect(readSnapshotIds(candidate.folder, idx).prevId).toBe(
        readSnapshotIds(candidate.folder, idx - 1).id
      );
    }
    expect(await revisions()).toEqual({ f001: 0, f002: 0, f003: 0, f004: 0 });
    expect(await fingerprint()).toBe(before);

    // Old writers carry on after the upgrade: they never name the revision, so it stays put.
    await db.execute(
      sql.raw(`
      update inbox_conversations set status='pending', priority='low', labels=array['a','b'], version=version+1 where id='${syntheticId('f', 1)}';
      update inbox_conversations set sort_at=now(), last_incoming_seq=9 where id='${syntheticId('f', 3)}';
      update inbox_conversations set assignee_member_id=assignee_member_id where id='${syntheticId('f', 4)}';
      insert into inbox_conversations (id, workspace_id, channel_id, contact_id, assignee_member_id, sort_at) values
        ('${syntheticId('f', 5)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 5)}',null,now()),
        ('${syntheticId('f', 6)}','${WORKSPACE_ID}','${CHANNEL_ID}','${syntheticId('e', 6)}','${FIRST_MEMBER_ID}',now());
    `)
    );
    expect(await revisions()).toEqual({ f001: 0, f002: 0, f003: 0, f004: 0, f005: 0, f006: 0 });

    // The trigger now counts assignee changes on a backfilled row, even beside other changes, one per row.
    await db.execute(
      sql.raw(`
      update inbox_conversations set assignee_member_id='${SECOND_MEMBER_ID}', status='pending', version=version+1 where id='${syntheticId('f', 3)}';
      update inbox_conversations set assignee_member_id='${FIRST_MEMBER_ID}' where id in ('${syntheticId('f', 1)}','${syntheticId('f', 2)}');
      update inbox_conversations set assignment_revision=50, assignee_member_id='${SECOND_MEMBER_ID}' where id='${syntheticId('f', 6)}';
      update inbox_conversations set assignment_revision=99 where id='${syntheticId('f', 4)}';
    `)
    );
    expect(await revisions()).toEqual({ f001: 1, f002: 1, f003: 1, f004: 0, f005: 0, f006: 1 });
    expect(await rejectedNegativeRevisionInsert(db, WORKSPACE_ID, CHANNEL_ID)).toEqual({
      code: PG_ERROR_CODES.CHECK_VIOLATION,
      constraint: NEGATIVE_REVISION_CONSTRAINT,
    });
  });
});
