import { createHash, randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { WorkspaceRole } from '@repo/contracts';
import {
  inboxChannelCredentials,
  inboxChannels,
  inboxConnectAttempts,
  workspaceMembers,
} from '@repo/database';
import { eq, sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { createSyntheticWhatsAppGateway } from '../../src/modules/integrations/metaNative/whatsapp/connect';
import { hashConnectTicket } from '../../src/modules/integrations/metaNative/whatsapp/connect/ticket';
import {
  createTestDatabase,
  FULL_MIGRATIONS_FOLDER,
  type TestDatabase,
} from '../utils/testDatabase';
import {
  addMember,
  connectTenant,
  createConnectApp,
  createRecordingCredentialWriter,
  syntheticMetaId,
  ticketFromSetupUrl,
  USER_HEADER,
} from '../utils/whatsappConnectFixtures';

const MIGRATION_IDX = 24;
const MIGRATION_TAG = '0024_inbox_connect_attempt_actor_user';
const PREVIOUS_IDX_WITH_ASSIGNMENT = 23;
const PREVIOUS_IDX_BEFORE_ASSIGNMENT = 22;
const SEEDED_DIGEST = 'synthetic-digest:seeded-before-the-actor-column';
const LEGACY_OPEN_TICKET = 'L'.repeat(43);
const TABLES = [
  'users',
  'workspaces',
  'workspace_members',
  'inbox_channels',
  'inbox_channel_credentials',
  'inbox_contacts',
  'inbox_conversations',
  'inbox_connect_attempts',
];

type JournalEntry = { idx: number; when: number; tag: string };
type Row = Record<string, unknown>;

/** Reads the journal entries of a migrations folder. */
function readEntries(folder: string): JournalEntry[] {
  const journal = JSON.parse(readFileSync(path.join(folder, 'meta', '_journal.json'), 'utf8')) as {
    entries: JournalEntry[];
  };
  return journal.entries;
}

/** Copies the migrations keeping entries up to `lastIdx`, so later migrations are still pending for the test. */
function copyMigrationsThrough(lastIdx: number): string {
  const target = mkdtempSync(path.join(tmpdir(), 'sd-actor-migrations-'));
  cpSync(FULL_MIGRATIONS_FOLDER, target, { recursive: true });
  const journalPath = path.join(target, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: JournalEntry[] };
  const kept = journal.entries.filter((entry) => entry.idx <= lastIdx);
  const keptTags = new Set(kept.map((entry) => entry.tag));
  for (const file of readdirSync(target)) {
    if (file.endsWith('.sql') && !keptTags.has(file.slice(0, -4))) rmSync(path.join(target, file));
  }
  journal.entries = kept;
  writeFileSync(journalPath, JSON.stringify(journal, null, 2));
  return target;
}

/** Reads the id and prevId of one numbered snapshot. */
function readSnapshotIds(idx: number) {
  const name = `${String(idx).padStart(4, '0')}_snapshot.json`;
  return JSON.parse(readFileSync(path.join(FULL_MIGRATIONS_FOLDER, 'meta', name), 'utf8')) as {
    id: string;
    prevId: string;
  };
}

describe('migration 0024: connect attempt actor (journal, snapshot and SQL)', () => {
  it('is the next entry after the merged assignment migration, later in time and contiguous', () => {
    const entries = readEntries(FULL_MIGRATIONS_FOLDER);
    expect(entries[MIGRATION_IDX]).toMatchObject({ idx: MIGRATION_IDX, tag: MIGRATION_TAG });
    expect(entries[PREVIOUS_IDX_WITH_ASSIGNMENT]).toMatchObject({
      idx: PREVIOUS_IDX_WITH_ASSIGNMENT,
      tag: '0023_inbox_assignment_revision',
    });
    entries.forEach((entry, position) => {
      expect(entry.idx).toBe(position);
      if (position > 0) expect(entry.when).toBeGreaterThan(entries[position - 1]!.when);
    });
  });

  it('chains its snapshot to the previous one and adds only the actor column and its reference', () => {
    expect(readSnapshotIds(MIGRATION_IDX).prevId).toBe(
      readSnapshotIds(PREVIOUS_IDX_WITH_ASSIGNMENT).id
    );
    const load = (idx: number) =>
      JSON.parse(
        readFileSync(
          path.join(
            FULL_MIGRATIONS_FOLDER,
            'meta',
            `${String(idx).padStart(4, '0')}_snapshot.json`
          ),
          'utf8'
        )
      ) as { tables: Record<string, { columns: Record<string, unknown>; foreignKeys: object }> };
    const before = load(PREVIOUS_IDX_WITH_ASSIGNMENT).tables['public.inbox_connect_attempts']!;
    const after = load(MIGRATION_IDX).tables['public.inbox_connect_attempts']!;
    expect(Object.keys(after.columns).filter((name) => !(name in before.columns))).toEqual([
      'actor_user_id',
    ]);
    expect(Object.keys(after.foreignKeys).filter((name) => !(name in before.foreignKeys))).toEqual([
      'inbox_connect_attempts_actor_user_id_users_id_fk',
    ]);
  });

  it('touches only the connect attempts table', () => {
    const text = readFileSync(path.join(FULL_MIGRATIONS_FOLDER, `${MIGRATION_TAG}.sql`), 'utf8');
    const tables = [...text.matchAll(/ALTER TABLE\s+"([a-z_]+)"/g)].map((match) => match[1]);
    expect([...new Set(tables)]).toEqual(['inbox_connect_attempts']);
    // Only ALTER TABLE statements: no data is updated, deleted or dropped.
    const statements = text.split('--> statement-breakpoint').map((statement) => statement.trim());
    expect(statements.every((statement) => statement.startsWith('ALTER TABLE'))).toBe(true);
  });
});

describe.each([
  ['0023 (the merged assignment migration)', PREVIOUS_IDX_WITH_ASSIGNMENT],
  [
    '0022 (before the assignment migration), through 0023 and 0024 together',
    PREVIOUS_IDX_BEFORE_ASSIGNMENT,
  ],
])('upgrading a synthetic database from %s with legacy connect attempts', (_name, startIdx) => {
  let test: TestDatabase;
  let startFolder: string;
  const legacyTickets = new Map<string, string>();
  const ids = {} as {
    workspace: string;
    member: string;
    user: string;
    otherMember: string;
    otherUser: string;
    channel: string;
    conversation: string;
    callingWorkspace: string;
    callingUser: string;
    callingMember: string;
    unknownWorkspace: string;
    unknownUser: string;
    instagramWorkspace: string;
    instagramUser: string;
  };
  let columnsBefore: Record<string, string[]> = {};
  let fingerprintsBefore: Record<string, string> = {};

  /** Lists the columns that exist right now for the tables under test. */
  async function currentColumns() {
    const rows = await test.db.execute<{ table_name: string; column_name: string }>(
      sql`select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in (${sql.join(
        TABLES.map((table) => sql`${table}`),
        sql`, `
      )}) order by table_name, ordinal_position`
    );
    const byTable: Record<string, string[]> = {};
    for (const row of rows) (byTable[row.table_name] ??= []).push(row.column_name);
    return byTable;
  }

  /** One digest per table over the given columns, so before and after compare the same data. */
  async function fingerprint(columnsByTable: Record<string, string[]>) {
    const digests: Record<string, string> = {};
    for (const table of TABLES) {
      const columns = columnsByTable[table]!.map((column) => `"${column}"`).join(', ');
      const rows = await test.db.execute<{ digest: string }>(
        sql.raw(
          `select md5(coalesce(string_agg(t::text, '|' order by t::text), '')) as digest from (select ${columns} from "${table}") t`
        )
      );
      digests[table] = rows[0]!.digest;
    }
    return digests;
  }

  /** Inserts a connect attempt with raw SQL, the way it was written before the actor column existed. */
  async function insertLegacyAttempt(
    workspaceId: string,
    memberId: string,
    options: {
      status: string;
      channelType?: string;
      expires?: string;
      ticket?: string;
      reconnectChannelId?: string | null;
      resultChannelId?: string | null;
    }
  ) {
    const { status, channelType = 'whatsapp', expires = "now() + interval '1 hour'" } = options;
    const ticket = options.ticket ?? randomBytes(32).toString('base64url');
    const reconnect = options.reconnectChannelId ? `'${options.reconnectChannelId}'` : 'null';
    const result = options.resultChannelId ? `'${options.resultChannelId}'` : 'null';
    const rows = await test.db.execute<{ id: string }>(
      sql.raw(
        `insert into inbox_connect_attempts (workspace_id, member_id, channel_type, ticket_hash, return_target, status, expires_at, reconnect_channel_id, result_channel_id, consumed_at)
         values ('${workspaceId}', '${memberId}', '${channelType}', '${hashConnectTicket(ticket)}', 'web', '${status}', ${expires}, ${reconnect}, ${result}, ${status === 'open' ? 'null' : 'now()'}) returning id`
      )
    );
    legacyTickets.set(rows[0]!.id, ticket);
    return rows[0]!.id;
  }

  beforeAll(async () => {
    // The database starts at the earlier schema and is filled the way the previous code filled it.
    startFolder = copyMigrationsThrough(startIdx);
    test = await createTestDatabase(startFolder);
    const { db } = test;
    const absent = await db.execute(
      sql`select 1 from information_schema.columns where table_name = 'inbox_connect_attempts' and column_name = 'actor_user_id'`
    );
    expect(absent).toHaveLength(0);

    const tenant = await connectTenant(db, WorkspaceRole.OWNER);
    const other = await addMember(db, tenant.workspaceId, WorkspaceRole.ADMIN);
    const calling = await connectTenant(db, WorkspaceRole.OWNER);
    const unknown = await connectTenant(db, WorkspaceRole.OWNER);
    const instagram = await connectTenant(db, WorkspaceRole.OWNER);
    Object.assign(ids, {
      workspace: tenant.workspaceId,
      member: tenant.memberId,
      user: tenant.userId,
      otherMember: other.memberId,
      otherUser: other.userId,
      callingWorkspace: calling.workspaceId,
      callingUser: calling.userId,
      callingMember: calling.memberId,
      unknownWorkspace: unknown.workspaceId,
      unknownUser: unknown.userId,
      instagramWorkspace: instagram.workspaceId,
      instagramUser: instagram.userId,
    });
    const [channel] = await db
      .insert(inboxChannels)
      .values({
        workspaceId: tenant.workspaceId,
        type: 'whatsapp',
        providerIdentityRef: syntheticMetaId(),
        displayName: 'Legacy number',
        status: 'connected',
      })
      .returning();
    ids.channel = channel!.id;
    await db.insert(inboxChannelCredentials).values({
      workspaceId: tenant.workspaceId,
      channelId: channel!.id,
      accessTokenEnc: SEEDED_DIGEST,
      keyId: 'synthetic-test',
    });
    const contact = await db.execute<{ id: string }>(
      sql`insert into inbox_contacts (workspace_id, channel_id, identity_ref) values (${tenant.workspaceId}, ${channel!.id}, ${syntheticMetaId()}) returning id`
    );
    const conversation = await db.execute<{ id: string }>(
      sql`insert into inbox_conversations (workspace_id, channel_id, contact_id, sort_at, assignee_member_id) values (${tenant.workspaceId}, ${channel!.id}, ${contact[0]!.id}, now(), ${tenant.memberId}) returning id`
    );
    ids.conversation = conversation[0]!.id;

    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, {
      status: 'open',
      ticket: LEGACY_OPEN_TICKET,
      reconnectChannelId: channel!.id,
    });
    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, {
      status: 'open',
      expires: "now() - interval '1 hour'",
    });
    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, {
      status: 'completed',
      resultChannelId: channel!.id,
    });
    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, { status: 'failed' });
    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, { status: 'cancelled' });
    await insertLegacyAttempt(tenant.workspaceId, tenant.memberId, {
      status: 'expired',
      expires: "now() - interval '1 day'",
    });
    await insertLegacyAttempt(calling.workspaceId, calling.memberId, {
      status: 'calling_provider',
    });
    await insertLegacyAttempt(unknown.workspaceId, unknown.memberId, { status: 'unknown' });
    await insertLegacyAttempt(instagram.workspaceId, instagram.memberId, {
      status: 'unknown',
      channelType: 'instagram',
    });
    await insertLegacyAttempt(instagram.workspaceId, instagram.memberId, {
      status: 'open',
      channelType: 'instagram',
    });
    columnsBefore = await currentColumns();
    fingerprintsBefore = await fingerprint(columnsBefore);
  });
  afterAll(async () => {
    await test?.dispose();
    if (startFolder) rmSync(startFolder, { recursive: true, force: true });
  });

  /** An app over the migrated database whose synthetic gateway records every provider step it is asked for. */
  function appOverMigratedDatabase() {
    const { gateway, calls } = createSyntheticWhatsAppGateway();
    const { writer, writes } = createRecordingCredentialWriter();
    const app = createConnectApp({ db: test.db, gateway, credentials: writer });
    const send = (
      workspaceId: string,
      requestPath: string,
      user: string | null,
      method: string,
      body?: unknown
    ) =>
      app.request(`/api/workspaces/${workspaceId}${requestPath}`, {
        method,
        headers: { 'content-type': 'application/json', ...(user ? { [USER_HEADER]: user } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    return { calls, writes, send };
  }

  it('applies the pending migrations with no error, one row each at its journal timestamp and file hash, and rewrites no existing data', async () => {
    await migrate(test.db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });
    const entries = readEntries(FULL_MIGRATIONS_FOLDER);
    const applied = await test.db.execute<{ hash: string; created_at: string }>(
      sql`select hash, created_at from drizzle.__drizzle_migrations order by created_at`
    );
    expect(applied).toHaveLength(entries.length);
    entries.forEach((entry, position) => {
      expect(Number(applied[position]!.created_at)).toBe(entry.when);
      const fileHash = createHash('sha256')
        .update(readFileSync(path.join(FULL_MIGRATIONS_FOLDER, `${entry.tag}.sql`), 'utf8'))
        .digest('hex');
      expect(applied[position]!.hash).toBe(fileHash);
    });
    expect(await fingerprint(columnsBefore)).toEqual(fingerprintsBefore);
    // A second run applies nothing and does not fail.
    await migrate(test.db, { migrationsFolder: FULL_MIGRATIONS_FOLDER });
    const again = await test.db.execute(sql`select 1 from drizzle.__drizzle_migrations`);
    expect(again).toHaveLength(entries.length);
  });

  it('adds actor_user_id as a nullable column with no default and an ON DELETE SET NULL users reference, and keeps the assignment trigger', async () => {
    const [actor] = await test.db.execute<Row>(
      sql`select data_type, is_nullable, column_default from information_schema.columns where table_name = 'inbox_connect_attempts' and column_name = 'actor_user_id'`
    );
    expect(actor).toMatchObject({ data_type: 'uuid', is_nullable: 'YES', column_default: null });
    const [reference] = await test.db.execute<Row>(
      sql`select confdeltype, confrelid::regclass::text as target from pg_constraint where conname = 'inbox_connect_attempts_actor_user_id_users_id_fk'`
    );
    expect(reference).toMatchObject({ confdeltype: 'n', target: 'users' });
    const triggers = await test.db.execute(
      sql`select 1 from pg_trigger where tgrelid = 'inbox_conversations'::regclass and tgname = 'inbox_conversations_assignment_revision'`
    );
    expect(triggers).toHaveLength(1);
    const own = await test.db.execute(
      sql`select 1 from pg_trigger where tgrelid = 'inbox_connect_attempts'::regclass and not tgisinternal`
    );
    expect(own).toHaveLength(0);
  });

  it('leaves every legacy attempt without an actor, inferring nothing from the member', async () => {
    const rows = await test.db.execute<{ total: string; with_actor: string }>(
      sql`select count(*)::text as total, count(actor_user_id)::text as with_actor from inbox_connect_attempts`
    );
    expect(rows[0]).toEqual({ total: '10', with_actor: '0' });
  });

  it('fails closed on a legacy open ticket: complete is refused, no provider step or credential write happens, and the row is untouched', async () => {
    const { calls, writes, send } = appOverMigratedDatabase();
    const legacyId = [...legacyTickets].find(([, ticket]) => ticket === LEGACY_OPEN_TICKET)![0];
    const load = async () =>
      (
        await test.db
          .select()
          .from(inboxConnectAttempts)
          .where(eq(inboxConnectAttempts.id, legacyId))
      )[0]!;
    const before = await load();
    const response = await send(ids.workspace, '/inbox/channels/whatsapp/complete', null, 'POST', {
      ticket: LEGACY_OPEN_TICKET,
      code: 'synthetic-ok',
      wabaId: syntheticMetaId(),
      phoneNumberId: syntheticMetaId(),
    });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe('connect_attempt_invalid');
    expect(calls).toHaveLength(0);
    expect(writes).toHaveLength(0);
    expect(await load()).toEqual(before);
    const credentials = await test.db
      .select()
      .from(inboxChannelCredentials)
      .where(eq(inboxChannelCredentials.channelId, ids.channel));
    expect(credentials.map((row) => row.accessTokenEnc)).toEqual([SEEDED_DIGEST]);
  });

  it('does not let any member read a legacy attempt, including the member recorded on it', async () => {
    const { send } = appOverMigratedDatabase();
    const legacyId = [...legacyTickets].find(([, ticket]) => ticket === LEGACY_OPEN_TICKET)![0];
    for (const user of [ids.user, ids.otherUser]) {
      const response = await send(
        ids.workspace,
        `/inbox/channels/whatsapp/connect/${legacyId}`,
        user,
        'GET'
      );
      expect(response.status).toBe(404);
    }
  });

  it('still blocks a new start while a legacy calling_provider or unknown WhatsApp attempt exists, but not for an Instagram one', async () => {
    const { calls, send } = appOverMigratedDatabase();
    for (const [workspaceId, userId] of [
      [ids.callingWorkspace, ids.callingUser],
      [ids.unknownWorkspace, ids.unknownUser],
    ] as const) {
      const response = await send(workspaceId, '/inbox/channels/whatsapp/connect', userId, 'POST', {
        returnTarget: 'web',
      });
      expect(response.status).toBe(409);
      expect((await response.json()).error.code).toBe('unknown_outcome');
    }
    const started = await send(
      ids.instagramWorkspace,
      '/inbox/channels/whatsapp/connect',
      ids.instagramUser,
      'POST',
      { returnTarget: 'web' }
    );
    expect(started.status).toBe(201);
    expect(calls).toHaveLength(0);
    const fresh = await test.db.execute<{ actor_user_id: string | null }>(
      sql`select actor_user_id from inbox_connect_attempts where workspace_id = ${ids.instagramWorkspace} and channel_type = 'whatsapp'`
    );
    expect(fresh).toEqual([{ actor_user_id: ids.instagramUser }]);
  });

  it('starts, completes and reads a new attempt beside the legacy rows, which new work supersedes but never adopts', async () => {
    const { send, writes } = appOverMigratedDatabase();
    const started = await send(
      ids.workspace,
      '/inbox/channels/whatsapp/connect',
      ids.user,
      'POST',
      {
        returnTarget: 'web',
      }
    );
    expect(started.status).toBe(201);
    const json = await started.json();
    const done = await send(ids.workspace, '/inbox/channels/whatsapp/complete', null, 'POST', {
      ticket: ticketFromSetupUrl(json.setupUrl) as string,
      code: 'synthetic-ok',
      wabaId: syntheticMetaId(),
      phoneNumberId: syntheticMetaId(),
    });
    expect(done.status).toBe(200);
    expect((await done.json()).status).toBe('completed');
    expect(writes).toHaveLength(1);
    const read = await send(
      ids.workspace,
      `/inbox/channels/whatsapp/connect/${json.attemptId}`,
      ids.user,
      'GET'
    );
    expect(read.status).toBe(200);
    const legacy = await test.db.execute<{ status: string; actor_user_id: string | null }>(
      sql`select status, actor_user_id from inbox_connect_attempts where workspace_id = ${ids.workspace} and id <> ${json.attemptId}`
    );
    expect(legacy.every((row) => row.actor_user_id === null)).toBe(true);
    // The two legacy open tickets were superseded; the resolved ones are as they were.
    expect(legacy.map((row) => row.status).sort()).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
      'completed',
      'expired',
      'failed',
    ]);
  });

  it('disconnect cancels a legacy open reconnect ticket for the channel but never a legacy calling_provider attempt', async () => {
    const { send } = appOverMigratedDatabase();
    const [channel] = await test.db
      .insert(inboxChannels)
      .values({
        workspaceId: ids.callingWorkspace,
        type: 'whatsapp',
        providerIdentityRef: syntheticMetaId(),
        displayName: 'Calling number',
        status: 'connected',
      })
      .returning();
    await insertLegacyAttempt(ids.callingWorkspace, ids.callingMember, {
      status: 'open',
      reconnectChannelId: channel!.id,
    });
    const response = await send(
      ids.callingWorkspace,
      `/inbox/channels/whatsapp/${channel!.id}`,
      ids.callingUser,
      'DELETE'
    );
    expect(response.status).toBeLessThan(300);
    const states = await test.db.execute<{ status: string }>(
      sql`select status from inbox_connect_attempts where workspace_id = ${ids.callingWorkspace}`
    );
    expect(states.map((row) => row.status).sort()).toEqual(['calling_provider', 'cancelled']);
  });

  it('keeps the actor reference SET NULL: once the member is removed and the user deleted, the attempt keeps its row but can no longer complete', async () => {
    const tenant = await connectTenant(test.db, WorkspaceRole.OWNER);
    const { send, calls } = appOverMigratedDatabase();
    const started = await send(
      tenant.workspaceId,
      '/inbox/channels/whatsapp/connect',
      tenant.userId,
      'POST',
      { returnTarget: 'web' }
    );
    expect(started.status).toBe(201);
    const json = await started.json();
    await test.db
      .update(workspaceMembers)
      .set({ removedAt: new Date(), userId: null })
      .where(eq(workspaceMembers.id, tenant.memberId));
    await test.db.execute(sql`delete from users where id = ${tenant.userId}`);
    const [row] = await test.db
      .select()
      .from(inboxConnectAttempts)
      .where(eq(inboxConnectAttempts.id, json.attemptId));
    expect(row!.actorUserId).toBeNull();
    const done = await send(tenant.workspaceId, '/inbox/channels/whatsapp/complete', null, 'POST', {
      ticket: ticketFromSetupUrl(json.setupUrl) as string,
      code: 'synthetic-ok',
      wabaId: syntheticMetaId(),
      phoneNumberId: syntheticMetaId(),
    });
    expect(done.status).toBe(409);
    expect(calls).toHaveLength(0);
  });

  it('keeps the assignment-revision trigger working: only an assignee change moves the revision, by exactly one', async () => {
    const revision = async () =>
      (
        await test.db.execute<{ assignment_revision: number }>(
          sql`select assignment_revision from inbox_conversations where id = ${ids.conversation}`
        )
      )[0]!.assignment_revision;
    expect(await revision()).toBe(0);
    await test.db.execute(
      sql`update inbox_conversations set status = 'resolved', version = version + 1 where id = ${ids.conversation}`
    );
    expect(await revision()).toBe(0);
    await test.db.execute(
      sql`update inbox_conversations set assignee_member_id = ${ids.otherMember} where id = ${ids.conversation}`
    );
    expect(await revision()).toBe(1);
    await test.db.execute(
      sql`update inbox_conversations set assignee_member_id = ${ids.otherMember} where id = ${ids.conversation}`
    );
    expect(await revision()).toBe(1);
  });
});
