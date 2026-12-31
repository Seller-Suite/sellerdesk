import { randomUUID } from 'node:crypto';
import { WorkspaceRole } from '@repo/contracts';
import {
  inboxAttachmentUploads,
  inboxContacts,
  inboxConversations,
  inboxMessageAttachments,
  inboxMessages,
  users,
  workspaceMembers,
  type Database,
} from '@repo/database';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createInboxAttachmentRoutes } from '../../src/modules/inboxAttachments/routes';
import { cleanupExpiredUploads } from '../../src/modules/inboxAttachments/cleanup';
import type {
  AttachmentReceiptOwnerReader,
  AttachmentStorage,
} from '../../src/modules/inboxAttachments/types';
import { createFakeAttachmentStorage } from '../utils/fakeAttachmentStorage';
import { overrideTransaction } from '../utils/overrideTransaction';
import { inboxTenant } from '../utils/inboxFixtures';
import { createTestDatabase, type TestDatabase } from '../utils/testDatabase';

let test: TestDatabase;
beforeAll(async () => {
  test = await createTestDatabase();
});
afterAll(async () => {
  await test?.dispose();
});
beforeEach(async () => {
  await test.truncateAll();
  originalActors.clear();
});

// Synthetic test values only. They stand in for a host's approved policy; the module itself has no default for any of them.
const TEST_POLICY = {
  downloadUrlTtlSeconds: 90,
  downloadUrlOrigin: 'https://objects.example.test',
};
const originalActors = new Map<string, string>();
const FIXED_NOW = new Date('2031-05-05T10:00:00.000Z');

type Tenant = Awaited<ReturnType<typeof inboxTenant>>;

// A second, ordinary member of an existing tenant, with its own user.
async function addMember(workspaceId: string, removed = false) {
  const token = randomUUID().replaceAll('-', '').slice(0, 16);
  const [user] = await test.db
    .insert(users)
    .values({ email: token + '@example.test', name: 'Other', username: 'other_' + token })
    .returning();
  const [member] = await test.db
    .insert(workspaceMembers)
    .values({
      workspaceId,
      displayName: 'Other',
      role: WorkspaceRole.AGENT,
      userId: user!.id,
      joinedAt: new Date(0),
      removedAt: removed ? new Date(1) : null,
    })
    .returning();
  return { userId: user!.id, memberId: member!.id };
}

// A message with one attachment row in a tenant's first channel; overrides adjust the message or the attachment.
async function seedAttachment(
  t: Tenant,
  {
    message = {} as Partial<typeof inboxMessages.$inferInsert>,
    attachment = {} as Partial<typeof inboxMessageAttachments.$inferInsert>,
  } = {}
) {
  const [contact] = await test.db
    .insert(inboxContacts)
    .values({ workspaceId: t.workspaceId, channelId: t.channelId, identityRef: randomUUID() })
    .returning();
  const [conversation] = await test.db
    .insert(inboxConversations)
    .values({
      workspaceId: t.workspaceId,
      channelId: t.channelId,
      contactId: contact!.id,
      sortAt: FIXED_NOW,
    })
    .returning();
  const [row] = await test.db
    .insert(inboxMessages)
    .values({
      workspaceId: t.workspaceId,
      channelId: t.channelId,
      conversationId: conversation!.id,
      seq: sql`nextval('inbox_item_seq')`,
      providerMessageId: `wamid-${randomUUID()}`,
      direction: 'incoming',
      origin: 'customer',
      kind: 'media',
      providerCreatedAt: FIXED_NOW,
      ...message,
    })
    .returning();
  const attachmentId = randomUUID();
  const [stored] = await test.db
    .insert(inboxMessageAttachments)
    .values({
      id: attachmentId,
      workspaceId: t.workspaceId,
      messageId: row!.id,
      kind: 'image',
      contentType: 'image/png',
      fileName: 'receipt.png',
      byteSize: 2048n,
      storagePath: `${t.workspaceId}/${conversation!.id}/${row!.id}/${attachmentId}.png`,
      copyStatus: 'copied',
      ...attachment,
    })
    .returning();
  return { attachment: stored!, messageId: row!.id, conversationId: conversation!.id };
}

// One upload reservation of a member, as some future issuance step would have left it.
async function seedUpload(
  t: Pick<Tenant, 'workspaceId'>,
  memberId: string,
  overrides: Partial<typeof inboxAttachmentUploads.$inferInsert> = {}
) {
  const id = overrides.id ?? randomUUID();
  const [row] = await test.db
    .insert(inboxAttachmentUploads)
    .values({
      id,
      workspaceId: t.workspaceId,
      memberId,
      kind: 'image',
      declaredContentType: 'image/png',
      declaredByteSize: 4096n,
      storagePath: `${t.workspaceId}/uploads/${id}`,
      expiresAt: new Date(FIXED_NOW.getTime() + 3_600_000),
      ...overrides,
    })
    .returning();
  // Synthetic historical creation proof, captured at insert rather than looked up at receipt time.
  const [owner] = await test.db
    .select({ userId: workspaceMembers.userId })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.id, memberId));
  if (owner?.userId) originalActors.set(row!.id, owner.userId);
  return row!;
}

// Mounts the real attachment routes with the real membership lookup, so cross-workspace and removed-member cases are genuine.
function mount(options: {
  sessionUserId: string | null;
  storage?: AttachmentStorage | null;
  policy?: unknown;
  receiptOwnerReader?: AttachmentReceiptOwnerReader | null;
  now?: () => Date;
  getSessionUserId?: () => string | null;
  db?: Database;
}) {
  const { sessionUserId } = options;
  // An explicit null or undefined is kept as given: only an omitted option falls back to the synthetic test value.
  const storage = 'storage' in options ? options.storage! : createFakeAttachmentStorage().storage;
  const policy = 'policy' in options ? options.policy : TEST_POLICY;
  const app = createInboxAttachmentRoutes({
    db: options.db ?? test.db,
    getSessionUser: async () => {
      const id = options.getSessionUserId ? options.getSessionUserId() : sessionUserId;
      return id ? { id, name: 'Seller', role: 'user' } : null;
    },
    findMembership: async (workspaceId, userId) => {
      const [member] = await test.db
        .select({ id: workspaceMembers.id, role: workspaceMembers.role })
        .from(workspaceMembers)
        .where(
          and(
            eq(workspaceMembers.workspaceId, workspaceId),
            eq(workspaceMembers.userId, userId),
            isNull(workspaceMembers.removedAt)
          )
        );
      return member ? { memberId: member.id, role: member.role as WorkspaceRole } : null;
    },
    storage,
    policy,
    now: options.now ?? (() => FIXED_NOW),
    receiptOwnerReader:
      'receiptOwnerReader' in options
        ? (options.receiptOwnerReader ?? undefined)
        : async (_tx, { uploadId }) => originalActors.get(uploadId) ?? null,
  });
  const base = (workspaceId: string) => `/api/workspaces/${workspaceId}/inbox/attachments`;
  return {
    download: (workspaceId: string, attachmentId: string, init?: RequestInit) =>
      app.request(`${base(workspaceId)}/${attachmentId}/url`, init),
    receipt: (workspaceId: string, uploadId: string) =>
      app.request(`${base(workspaceId)}/uploads/${uploadId}`),
  };
}

describe('GET /inbox/attachments/:attachmentId/url over real Postgres', () => {
  it('signs exactly the row key with the injected lifetime, privately, and exposes no key, path or extra field', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    const response = await mount({ sessionUserId: t.userId, storage: fake.storage }).download(
      t.workspaceId,
      attachment.id
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual([
      'attachmentId',
      'byteSize',
      'contentType',
      'expiresAt',
      'fileName',
      'kind',
      'url',
      'workspaceId',
    ]);
    expect(body).toMatchObject({
      workspaceId: t.workspaceId,
      attachmentId: attachment.id,
      kind: 'image',
      contentType: 'image/png',
      fileName: 'receipt.png',
      byteSize: 2048,
      expiresAt: new Date(FIXED_NOW.getTime() + 90_000).toISOString(),
    });
    expect(fake.signCalls).toHaveLength(1);
    expect(fake.signCalls[0]).toMatchObject({
      key: attachment.storagePath,
      expiresInSeconds: 90,
      disposition: 'attachment',
      contentType: 'image/png',
      fileName: 'receipt.png',
    });
    // The storage key is the server's secret: it appears in the signed URL only as the store builds it, never as its own field.
    expect(Object.keys(body)).not.toContain('storagePath');
    expect(JSON.stringify({ ...body, url: undefined })).not.toContain(attachment.storagePath!);
  });

  it('never stores the signed URL anywhere in the database', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    const response = await mount({ sessionUserId: t.userId, storage: fake.storage }).download(
      t.workspaceId,
      attachment.id
    );
    const { url } = await response.json();
    const signature = new URL(url).searchParams.get('signature')!;
    for (const table of ['inbox_message_attachments', 'inbox_attachment_uploads', 'audit_events']) {
      const rows = await test.db.execute(
        sql.raw(`select row_to_json(t)::text as j from ${table} t`)
      );
      expect(JSON.stringify(rows)).not.toContain(signature);
    }
  });

  it('answers a not-copied, deleted or foreign-prefixed attachment exactly like an unknown id', async () => {
    const t = await inboxTenant(test.db);
    const fake = createFakeAttachmentStorage();
    const app = mount({ sessionUserId: t.userId, storage: fake.storage });
    const unknown = await app.download(t.workspaceId, randomUUID());
    expect(unknown.status).toBe(404);
    const unknownBody = await unknown.json();
    expect(unknownBody.error.code).toBe('attachment_not_found');

    const ids: string[] = [];
    for (const copyStatus of ['pending', 'failed', 'expired'] as const) {
      const { attachment } = await seedAttachment(t, {
        attachment: { copyStatus, storagePath: copyStatus === 'pending' ? null : undefined },
      });
      ids.push(attachment.id);
    }
    const deleted = await seedAttachment(t, {
      message: { isDeleted: true, content: '' },
    });
    ids.push(deleted.attachment.id);
    const poisoned = await seedAttachment(t, {
      attachment: { storagePath: `${randomUUID()}/other/tenant/object.png` },
    });
    ids.push(poisoned.attachment.id);
    const traversal = await seedAttachment(t, {
      attachment: { storagePath: `${t.workspaceId}/../${randomUUID()}/object.png` },
    });
    ids.push(traversal.attachment.id);

    for (const id of ids) {
      const response = await app.download(t.workspaceId, id);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(unknownBody);
    }
    expect(fake.signCalls).toHaveLength(0);
  });

  it("refuses another workspace's attachment and another workspace's route, signing nothing", async () => {
    const a = await inboxTenant(test.db);
    const b = await inboxTenant(test.db);
    const { attachment: foreign } = await seedAttachment(b);
    const fake = createFakeAttachmentStorage();
    const asA = mount({ sessionUserId: a.userId, storage: fake.storage });

    const crossId = await asA.download(a.workspaceId, foreign.id);
    expect(crossId.status).toBe(404);
    expect((await crossId.json()).error.code).toBe('attachment_not_found');

    // The row predicate stands on its own: another workspace's row is not found even when its key carries this workspace's prefix.
    const { attachment: lookalike } = await seedAttachment(b, {
      attachment: { storagePath: `${a.workspaceId}/lookalike/${randomUUID()}.png` },
    });
    const lookalikeResponse = await asA.download(a.workspaceId, lookalike.id);
    expect(lookalikeResponse.status).toBe(404);

    const crossRoute = await asA.download(b.workspaceId, foreign.id);
    expect(crossRoute.status).toBe(404);
    expect((await crossRoute.json()).error.code).toBe('workspace_not_found');
    expect(fake.signCalls).toHaveLength(0);
  });

  it('refuses no session, a removed member and a malformed id without signing', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const removed = await addMember(t.workspaceId, true);
    const outsider = await addMember((await inboxTenant(test.db)).workspaceId);
    const fake = createFakeAttachmentStorage();

    const noSession = await mount({ sessionUserId: null, storage: fake.storage }).download(
      t.workspaceId,
      attachment.id
    );
    expect(noSession.status).toBe(401);

    for (const userId of [removed.userId, outsider.userId]) {
      const response = await mount({ sessionUserId: userId, storage: fake.storage }).download(
        t.workspaceId,
        attachment.id
      );
      expect(response.status).toBe(404);
      expect((await response.json()).error.code).toBe('workspace_not_found');
    }

    const malformed = await mount({ sessionUserId: t.userId, storage: fake.storage }).download(
      t.workspaceId,
      'not-a-uuid'
    );
    expect(malformed.status).toBe(422);
    expect(fake.signCalls).toHaveLength(0);
  });

  it('refuses a member whose database row no longer matches the session (fresh actor check)', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    // The session finder still claims the member, but the member was removed after the membership lookup.
    const app = createInboxAttachmentRoutes({
      db: test.db,
      getSessionUser: async () => ({ id: t.userId, name: 'Seller', role: 'user' }),
      findMembership: async () => ({ memberId: t.memberId, role: WorkspaceRole.AGENT }),
      storage: fake.storage,
      policy: TEST_POLICY,
      now: () => FIXED_NOW,
    });
    await test.db
      .update(workspaceMembers)
      .set({ removedAt: new Date() })
      .where(eq(workspaceMembers.id, t.memberId));
    const response = await app.request(
      `/api/workspaces/${t.workspaceId}/inbox/attachments/${attachment.id}/url`
    );
    expect(response.status).toBe(404);
    expect(fake.signCalls).toHaveLength(0);
  });

  it('serves an attachment on a private note to a member who can read the inbox', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t, {
      message: {
        direction: 'outgoing',
        origin: 'seller',
        isPrivate: true,
        providerMessageId: null,
        deliveryStatus: null,
        senderMemberId: t.memberId,
      },
    });
    const response = await mount({ sessionUserId: t.userId }).download(
      t.workspaceId,
      attachment.id
    );
    expect(response.status).toBe(200);
  });

  it('is refused with 503 and nothing signed when the store or the policy is not configured', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    for (const options of [
      { storage: null, policy: TEST_POLICY },
      { storage: fake.storage, policy: null },
      { storage: fake.storage, policy: undefined },
      { storage: null, policy: null },
    ]) {
      const response = await mount({ sessionUserId: t.userId, ...options }).download(
        t.workspaceId,
        attachment.id
      );
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('service_unavailable');
      expect(response.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(fake.signCalls).toHaveLength(0);
  });

  it('refuses an incomplete or invented policy when the routes are built', () => {
    for (const policy of [
      {},
      { downloadUrlTtlSeconds: 0 },
      { downloadUrlTtlSeconds: 5, extra: 1 },
    ]) {
      expect(() => mount({ sessionUserId: null, policy })).toThrow('attachment_policy_invalid');
    }
  });

  it('turns a storage failure into a generic 503 that carries no provider text, key or URL', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    fake.state.signFailure = `SECRET provider text ${attachment.storagePath}`;
    const response = await mount({ sessionUserId: t.userId, storage: fake.storage }).download(
      t.workspaceId,
      attachment.id
    );
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain(attachment.storagePath!);
  });

  it('refuses a store answer that is not an http(s) URL', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const storage = {
      createDownloadUrl: async () => ({
        url: 'javascript:alert(1)',
        expiresAt: new Date(FIXED_NOW.getTime() + 90_000),
      }),
      delete: async () => {},
    };
    const response = await mount({ sessionUserId: t.userId, storage }).download(
      t.workspaceId,
      attachment.id
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('javascript');
  });

  it.each([
    ['another origin', 'https://foreign.example.test/file', 90_000],
    ['embedded credentials', 'https://user:password@objects.example.test/file', 90_000],
    ['plain HTTP', 'http://objects.example.test/file', 90_000],
    ['expiry beyond the approved deadline', 'https://objects.example.test/file', 90_001],
    ['already expired', 'https://objects.example.test/file', 0],
  ] as const)('refuses signed URL with %s', async (_label, url, expiry) => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const storage: AttachmentStorage = {
      createDownloadUrl: async () => ({ url, expiresAt: new Date(FIXED_NOW.getTime() + expiry) }),
      delete: async () => {},
    };
    const response = await mount({ sessionUserId: t.userId, storage }).download(
      t.workspaceId,
      attachment.id
    );
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain(url);
  });

  it.each([
    'rebound member',
    'deleted message',
    'changed object',
    'revoked session',
    'expired',
  ] as const)(
    'rechecks a held signer response after %s before exposing the URL',
    async (change) => {
      const t = await inboxTenant(test.db);
      const { attachment, messageId } = await seedAttachment(t);
      const fake = createFakeAttachmentStorage();
      let release!: () => void;
      fake.state.signGate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let now = FIXED_NOW;
      let sessionUser: string | null = t.userId;
      const pending = mount({
        sessionUserId: t.userId,
        storage: fake.storage,
        now: () => now,
        getSessionUserId: () => sessionUser,
      }).download(t.workspaceId, attachment.id);
      while (fake.signCalls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
      if (change === 'rebound member') {
        const foreign = await inboxTenant(test.db);
        await test.db
          .update(workspaceMembers)
          .set({ userId: foreign.userId })
          .where(eq(workspaceMembers.id, t.memberId));
      } else if (change === 'deleted message') {
        await test.db
          .update(inboxMessages)
          .set({ isDeleted: true })
          .where(eq(inboxMessages.id, messageId));
      } else if (change === 'changed object') {
        await test.db
          .update(inboxMessageAttachments)
          .set({ storagePath: t.workspaceId + '/replacement', version: attachment.version + 1 })
          .where(eq(inboxMessageAttachments.id, attachment.id));
      } else if (change === 'revoked session') sessionUser = null;
      else now = new Date(FIXED_NOW.getTime() + 90_001);
      release();
      const response = await pending;
      expect(response.status).toBe(
        change === 'revoked session' ? 401 : change === 'expired' ? 503 : 404
      );
      expect(await response.text()).not.toContain('signature=');
    }
  );

  it.each([null, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'malformed'])(
    'refuses a signed URL when the original session disappears/changes during its final DB snapshot: %p',
    async (replacement) => {
      const t = await inboxTenant(test.db);
      const { attachment } = await seedAttachment(t);
      let actualSession: string | null = t.userId;
      let snapshots = 0;
      const changed = overrideTransaction(test.db, (read, config) =>
        test.db.transaction(async (tx) => {
          const count = ++snapshots;
          const result = await read(tx);
          if (count === 2) actualSession = replacement;
          return result;
        }, config)
      );
      const response = await mount({
        sessionUserId: t.userId,
        db: changed,
        getSessionUserId: () => actualSession,
      }).download(t.workspaceId, attachment.id);
      expect(snapshots).toBe(2);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain('signature=');
    }
  );

  it('hands the request abort signal to the store', async () => {
    const t = await inboxTenant(test.db);
    const { attachment } = await seedAttachment(t);
    const fake = createFakeAttachmentStorage();
    fake.state.signGate = new Promise(() => {});
    const controller = new AbortController();
    const pending = mount({ sessionUserId: t.userId, storage: fake.storage }).download(
      t.workspaceId,
      attachment.id,
      { signal: controller.signal }
    );
    while (fake.signCalls.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await Promise.resolve(pending).catch(() => undefined);
    expect(fake.signCalls[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(fake.state.sawAbort).toBe(true);
  });
});

describe('GET /inbox/attachments/uploads/:uploadId over real Postgres', () => {
  it('returns the owner their receipt with exactly the public fields and no key or URL', async () => {
    const t = await inboxTenant(test.db);
    const upload = await seedUpload(t, t.memberId, { status: 'validated' });
    const response = await mount({ sessionUserId: t.userId }).receipt(t.workspaceId, upload.id);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(body).toEqual({
      workspaceId: t.workspaceId,
      uploadId: upload.id,
      kind: 'image',
      status: 'validated',
      declaredContentType: 'image/png',
      declaredByteSize: 4096,
      expiresAt: upload.expiresAt.toISOString(),
      consumed: false,
    });
    expect(JSON.stringify(body)).not.toContain(upload.storagePath);
  });

  it('fails closed without historical owner proof and refuses a member rebound to a different user', async () => {
    const t = await inboxTenant(test.db);
    const upload = await seedUpload(t, t.memberId);
    const noProof = await mount({ sessionUserId: t.userId, receiptOwnerReader: null }).receipt(
      t.workspaceId,
      upload.id
    );
    expect(noProof.status).toBe(404);
    const foreign = await inboxTenant(test.db);
    await test.db
      .update(workspaceMembers)
      .set({ userId: foreign.userId })
      .where(eq(workspaceMembers.id, t.memberId));
    const rebound = await mount({ sessionUserId: foreign.userId }).receipt(
      t.workspaceId,
      upload.id
    );
    expect(rebound.status).toBe(404);
    expect(await rebound.text()).not.toContain(upload.storagePath);
  });

  it.each([null, 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', 'malformed'])(
    'refuses a receipt when the original session disappears/changes during historical proof: %p',
    async (replacement) => {
      const t = await inboxTenant(test.db);
      const upload = await seedUpload(t, t.memberId);
      let actualSession: string | null = t.userId;
      const response = await mount({
        sessionUserId: t.userId,
        getSessionUserId: () => actualSession,
        receiptOwnerReader: async (_tx, { uploadId }) => {
          await Promise.resolve();
          actualSession = replacement;
          return originalActors.get(uploadId) ?? null;
        },
      }).receipt(t.workspaceId, upload.id);
      expect(response.status).toBe(401);
      expect(await response.text()).not.toContain(upload.id);
    }
  );

  it('reports a consumed upload as consumed', async () => {
    const t = await inboxTenant(test.db);
    const { messageId } = await seedAttachment(t, {
      message: {
        direction: 'outgoing',
        origin: 'seller',
        providerMessageId: null,
        deliveryStatus: 'pending',
        senderMemberId: t.memberId,
      },
    });
    const upload = await seedUpload(t, t.memberId, {
      status: 'consumed',
      consumedMessageId: messageId,
    });
    const response = await mount({ sessionUserId: t.userId }).receipt(t.workspaceId, upload.id);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'consumed', consumed: true });
  });

  it('is not readable by another member, another workspace, no session or an unknown id', async () => {
    const t = await inboxTenant(test.db);
    const other = await addMember(t.workspaceId);
    const foreign = await inboxTenant(test.db);
    const upload = await seedUpload(t, t.memberId);
    const foreignUpload = await seedUpload(foreign, foreign.memberId);

    const asOther = await mount({ sessionUserId: other.userId }).receipt(t.workspaceId, upload.id);
    expect(asOther.status).toBe(404);
    expect((await asOther.json()).error.code).toBe('attachment_not_found');

    const crossWorkspaceId = await mount({ sessionUserId: t.userId }).receipt(
      t.workspaceId,
      foreignUpload.id
    );
    expect(crossWorkspaceId.status).toBe(404);

    const crossWorkspaceRoute = await mount({ sessionUserId: t.userId }).receipt(
      foreign.workspaceId,
      foreignUpload.id
    );
    expect(crossWorkspaceRoute.status).toBe(404);
    expect((await crossWorkspaceRoute.json()).error.code).toBe('workspace_not_found');

    expect((await mount({ sessionUserId: null }).receipt(t.workspaceId, upload.id)).status).toBe(
      401
    );
    expect(
      (await mount({ sessionUserId: t.userId }).receipt(t.workspaceId, randomUUID())).status
    ).toBe(404);
    expect((await mount({ sessionUserId: t.userId }).receipt(t.workspaceId, 'nope')).status).toBe(
      422
    );
  });

  it('stays readable when no store or policy is configured', async () => {
    const t = await inboxTenant(test.db);
    const upload = await seedUpload(t, t.memberId);
    const response = await mount({ sessionUserId: t.userId, storage: null, policy: null }).receipt(
      t.workspaceId,
      upload.id
    );
    expect(response.status).toBe(200);
  });
});

describe('cleanupExpiredUploads over real Postgres', () => {
  const before = new Date(FIXED_NOW.getTime() - 1000);
  const after = new Date(FIXED_NOW.getTime() + 1000);

  async function remainingIds() {
    const rows = await test.db
      .select({ id: inboxAttachmentUploads.id })
      .from(inboxAttachmentUploads);
    return rows.map((row) => row.id).sort();
  }

  it('removes expired pending, validated and rejected rows with their objects and leaves everything else', async () => {
    const t = await inboxTenant(test.db);
    const expired = [
      await seedUpload(t, t.memberId, { status: 'pending', expiresAt: before }),
      await seedUpload(t, t.memberId, { status: 'validated', expiresAt: before }),
      await seedUpload(t, t.memberId, { status: 'rejected', expiresAt: before }),
    ];
    const live = await seedUpload(t, t.memberId, { status: 'pending', expiresAt: after });
    const { messageId } = await seedAttachment(t, {
      message: {
        direction: 'outgoing',
        origin: 'seller',
        providerMessageId: null,
        deliveryStatus: 'pending',
        senderMemberId: t.memberId,
      },
    });
    const consumed = await seedUpload(t, t.memberId, {
      status: 'consumed',
      consumedMessageId: messageId,
      expiresAt: before,
    });
    const fake = createFakeAttachmentStorage(
      [...expired, live, consumed].map((row) => row.storagePath)
    );

    const result = await cleanupExpiredUploads({
      db: test.db,
      storage: fake.storage,
      objectOwnership: fake.objectOwnership,
      now: FIXED_NOW,
      batchSize: 50,
    });
    expect(result).toEqual({ removed: 3, failed: 0, skipped: 0, aborted: false });
    expect(await remainingIds()).toEqual([live.id, consumed.id].sort());
    for (const row of expired) expect(fake.objects.has(row.storagePath)).toBe(false);
    expect(fake.objects.has(live.storagePath)).toBe(true);
    expect(fake.objects.has(consumed.storagePath)).toBe(true);
  });

  it('skips consumed references, shared keys and an absent or mismatched exclusive lease', async () => {
    const t = await inboxTenant(test.db);
    const { attachment, messageId } = await seedAttachment(t);
    const consumed = await seedUpload(t, t.memberId, {
      status: 'pending',
      consumedMessageId: messageId,
      expiresAt: before,
    });
    const shared = await seedUpload(t, t.memberId, {
      storagePath: attachment.storagePath!,
      expiresAt: before,
    });
    const orphan = await seedUpload(t, t.memberId, { expiresAt: before });
    const fake = createFakeAttachmentStorage([
      consumed.storagePath,
      shared.storagePath,
      orphan.storagePath,
    ]);
    const options = { db: test.db, storage: fake.storage, now: FIXED_NOW, batchSize: 10 };
    expect(await cleanupExpiredUploads(options)).toMatchObject({ removed: 0 });
    expect(fake.deleteCalls).toEqual([]);
    const released = jest.fn(async () => {});
    expect(
      await cleanupExpiredUploads({
        ...options,
        objectOwnership: {
          acquireExclusiveUploadObject: async (scope) => ({
            ...scope,
            key: scope.key + '/wrong',
            release: released,
          }),
        },
      })
    ).toMatchObject({ removed: 0 });
    expect(released).toHaveBeenCalled();
    expect(fake.deleteCalls).toEqual([]);
    expect(
      await cleanupExpiredUploads({ ...options, objectOwnership: fake.objectOwnership })
    ).toMatchObject({ removed: 1 });
    expect(fake.deleteCalls).toEqual([orphan.storagePath]);
    expect(await remainingIds()).toEqual([consumed.id, shared.id].sort());
    expect(fake.objects.has(shared.storagePath)).toBe(true);
    expect(fake.objects.has(consumed.storagePath)).toBe(true);
  });

  it('keeps a row whose object could not be deleted and removes it on the next run', async () => {
    const t = await inboxTenant(test.db);
    const stuck = await seedUpload(t, t.memberId, { expiresAt: before });
    const fine = await seedUpload(t, t.memberId, { expiresAt: before });
    const fake = createFakeAttachmentStorage([stuck.storagePath, fine.storagePath]);
    fake.state.deleteFailureKeys.add(stuck.storagePath);
    const run = () =>
      cleanupExpiredUploads({
        db: test.db,
        storage: fake.storage,
        objectOwnership: fake.objectOwnership,
        now: FIXED_NOW,
        batchSize: 10,
      });

    expect(await run()).toMatchObject({ removed: 1, failed: 1 });
    expect(await remainingIds()).toEqual([stuck.id]);
    expect(fake.objects.has(stuck.storagePath)).toBe(true);

    fake.state.deleteFailureKeys.clear();
    expect(await run()).toMatchObject({ removed: 1, failed: 0 });
    expect(await remainingIds()).toEqual([]);
    expect(fake.objects.size).toBe(0);
  });

  it("never deletes an object outside the row's own workspace prefix", async () => {
    const t = await inboxTenant(test.db);
    const foreignKey = `${randomUUID()}/uploads/${randomUUID()}`;
    const poisoned = await seedUpload(t, t.memberId, {
      expiresAt: before,
      storagePath: foreignKey,
    });
    const fake = createFakeAttachmentStorage([foreignKey]);
    const result = await cleanupExpiredUploads({
      db: test.db,
      storage: fake.storage,
      objectOwnership: fake.objectOwnership,
      now: FIXED_NOW,
      batchSize: 10,
    });
    expect(result).toMatchObject({ removed: 0, failed: 1 });
    expect(fake.deleteCalls).toEqual([]);
    expect(fake.objects.has(foreignKey)).toBe(true);
    expect(await remainingIds()).toEqual([poisoned.id]);
  });

  it('honours the batch size, takes the oldest first, and refuses a missing or invalid batch size', async () => {
    const t = await inboxTenant(test.db);
    const rows = [];
    for (let index = 0; index < 5; index += 1) {
      rows.push(
        await seedUpload(t, t.memberId, { expiresAt: new Date(before.getTime() - index * 1000) })
      );
    }
    const fake = createFakeAttachmentStorage(rows.map((row) => row.storagePath));
    const result = await cleanupExpiredUploads({
      db: test.db,
      storage: fake.storage,
      objectOwnership: fake.objectOwnership,
      now: FIXED_NOW,
      batchSize: 2,
    });
    expect(result.removed).toBe(2);
    expect(fake.deleteCalls).toEqual([rows[4]!.storagePath, rows[3]!.storagePath]);
    expect(await remainingIds()).toHaveLength(3);
    for (const batchSize of [0, -1, 1.5, Number.NaN, undefined as unknown as number]) {
      await expect(
        cleanupExpiredUploads({
          db: test.db,
          storage: fake.storage,
          objectOwnership: fake.objectOwnership,
          now: FIXED_NOW,
          batchSize,
        })
      ).rejects.toThrow('batch_size_invalid');
    }
  });

  it('stops between rows when aborted, leaving the rest for the next run', async () => {
    const t = await inboxTenant(test.db);
    const rows = [
      await seedUpload(t, t.memberId, { expiresAt: before }),
      await seedUpload(t, t.memberId, { expiresAt: new Date(before.getTime() + 1) }),
    ];
    const fake = createFakeAttachmentStorage(rows.map((row) => row.storagePath));
    const controller = new AbortController();
    const originalDelete = fake.storage.delete;
    fake.storage.delete = async (key, options) => {
      await originalDelete(key, options);
      controller.abort();
    };
    const result = await cleanupExpiredUploads({
      db: test.db,
      storage: fake.storage,
      objectOwnership: fake.objectOwnership,
      now: FIXED_NOW,
      batchSize: 10,
      signal: controller.signal,
    });
    expect(result).toEqual({ removed: 1, failed: 0, skipped: 0, aborted: true });
    expect(await remainingIds()).toEqual([rows[1]!.id]);
  });

  it('lets two overlapping runs share the work without deleting any object twice', async () => {
    const t = await inboxTenant(test.db);
    const rows = [];
    for (let index = 0; index < 6; index += 1) {
      rows.push(await seedUpload(t, t.memberId, { expiresAt: before }));
    }
    const fake = createFakeAttachmentStorage(rows.map((row) => row.storagePath));
    const options = {
      db: test.db,
      storage: fake.storage,
      objectOwnership: fake.objectOwnership,
      now: FIXED_NOW,
      batchSize: 10,
    };
    const [first, second] = await Promise.all([
      cleanupExpiredUploads(options),
      cleanupExpiredUploads(options),
    ]);
    expect(first.removed + second.removed).toBe(6);
    expect(new Set(fake.deleteCalls).size).toBe(fake.deleteCalls.length);
    expect(await remainingIds()).toEqual([]);
  });
});
