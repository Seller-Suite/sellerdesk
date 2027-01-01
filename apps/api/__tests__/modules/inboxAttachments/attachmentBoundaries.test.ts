import { permissionsForRole, WorkspaceRole, WorkspaceStatus } from '@repo/contracts';
import { inboxAttachmentUploads, inboxMessageAttachments } from '@repo/database';

import { cleanupExpiredUploads } from '../../../src/modules/inboxAttachments/cleanup';
import { INBOX_ATTACHMENTS_ENABLED } from '../../../src/modules/inboxAttachments/constants';
import { issueAttachmentDownloadUrl } from '../../../src/modules/inboxAttachments/downloadUrl';
import {
  findDownloadableAttachment,
  findUploadReceipt,
} from '../../../src/modules/inboxAttachments/queries';
import { createInboxAttachmentRoutes } from '../../../src/modules/inboxAttachments/routes';
import type {
  AttachmentDependencies,
  AttachmentObjectOwnership,
  AttachmentObjectScope,
  AttachmentStorage,
} from '../../../src/modules/inboxAttachments/types';
import { createFakeAttachmentStorage } from '../../utils/fakeAttachmentStorage';
import { argsOf, createFakeDatabase } from '../../utils/fakeDatabase';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const actorUserId = '22222222-2222-4222-8222-222222222222';
const memberId = '33333333-3333-4333-8333-333333333333';
const attachmentId = '44444444-4444-4444-8444-444444444444';
const messageId = '55555555-5555-4555-8555-555555555555';
const uploadId = '66666666-6666-4666-8666-666666666666';
const key = `${workspaceId}/synthetic/object`;
const now = new Date('2031-05-05T10:00:00.000Z');
const policy = { downloadUrlOrigin: 'https://objects.example.test', downloadUrlTtlSeconds: 90 };
const actor = { actorUserId, memberId, permissions: permissionsForRole(WorkspaceRole.OWNER) };
const session = { id: actorUserId, name: 'Synthetic actor', role: 'user' };
const attachment = {
  id: attachmentId,
  messageId,
  version: 1,
  kind: 'image',
  contentType: 'image/png',
  fileName: 'test.png',
  byteSize: 20n,
  storagePath: key,
};
const upload = {
  id: uploadId,
  kind: 'image',
  status: 'pending',
  declaredContentType: 'image/png',
  declaredByteSize: 20n,
  expiresAt: now,
  consumedMessageId: null,
};
const candidate = { uploadId, workspaceId, key };
const base = `/api/workspaces/${workspaceId}/inbox/attachments`;
const receiptPath = `${base}/uploads/${uploadId}`;
const downloadPath = `${base}/${attachmentId}/url`;

/** Queued DB snapshots exercise the actual actor and business logic; SQL is covered separately by real PG. */
function snapshot(rows: unknown[]) {
  return [
    [{ status: WorkspaceStatus.ACTIVE }],
    [{ role: WorkspaceRole.OWNER, joinedAt: now }],
    rows,
  ];
}
function fakeRoute(results: unknown[], overrides: Partial<AttachmentDependencies> = {}) {
  const fake = createFakeAttachmentStorage();
  const { db, calls } = createFakeDatabase(results);
  const app = createInboxAttachmentRoutes({
    db,
    getSessionUser: async () => session,
    findMembership: async () => ({ memberId, role: WorkspaceRole.OWNER }),
    storage: fake.storage,
    policy,
    now: () => now,
    receiptOwnerReader: async () => actorUserId,
    ...overrides,
  });
  return { app, fake, calls };
}
async function refusal(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const body = await response.text();
  expect(JSON.parse(body)).toMatchObject({ error: { code } });
  for (const privateValue of [key, 'signature=', 'synthetic provider failure'])
    expect(body).not.toContain(privateValue);
}

describe('bounded attachment authority snapshots', () => {
  it('returns only copied metadata from authorized read and does not take a row lock in its read-only transaction', async () => {
    const { db, calls } = createFakeDatabase(snapshot([attachment]));
    const tx = jest.spyOn(db, 'transaction');
    await expect(findDownloadableAttachment(workspaceId, db, actor, attachmentId)).resolves.toEqual(
      { ...attachment, byteSize: 20 }
    );
    expect(tx).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
    expect(argsOf(calls, 'from').at(-1)).toEqual([inboxMessageAttachments]);
    expect(argsOf(calls, 'limit')).toEqual([[1]]);
    expect(argsOf(calls, 'for')).toEqual([]);
  });
  it.each([
    { rows: [] },
    { rows: [{ ...attachment, storagePath: null }] },
    { rows: [{ ...attachment, storagePath: 'other/object' }] },
  ])('conceals missing or invalid object rows', async ({ rows }) => {
    const { db } = createFakeDatabase(snapshot(rows));
    await expect(
      findDownloadableAttachment(workspaceId, db, actor, attachmentId)
    ).rejects.toMatchObject({ code: 'attachment_not_found' });
  });
  it('refuses a retired snapshot actor before private attachment lookup', async () => {
    const { db, calls } = createFakeDatabase([[{ status: WorkspaceStatus.ACTIVE }], []]);
    await expect(findDownloadableAttachment(workspaceId, db, actor, attachmentId)).rejects.toThrow(
      'workspace_not_found'
    );
    expect(argsOf(calls, 'from')).toHaveLength(2);
  });
  it.each(['pending', 'consumed'] as const)(
    'binds original creator before reporting %s receipt without storage fields',
    async (status) => {
      const { db, calls } = createFakeDatabase(snapshot([{ ...upload, status }]));
      const owner = jest.fn(async () => actorUserId);
      const result = await findUploadReceipt(workspaceId, db, actor, uploadId, owner);
      expect(owner).toHaveBeenCalledWith(db, { workspaceId, uploadId, memberId });
      expect(result).toEqual({
        workspaceId,
        uploadId,
        kind: 'image',
        status,
        declaredContentType: 'image/png',
        declaredByteSize: 20,
        expiresAt: now.toISOString(),
        consumed: status === 'consumed',
      });
      expect(argsOf(calls, 'from').at(-1)).toEqual([inboxAttachmentUploads]);
      expect(argsOf(calls, 'limit')).toEqual([[1]]);
    }
  );
  it('honors already-consumed row marker even with other status', async () => {
    const { db } = createFakeDatabase(snapshot([{ ...upload, consumedMessageId: messageId }]));
    await expect(
      findUploadReceipt(workspaceId, db, actor, uploadId, async () => actorUserId)
    ).resolves.toMatchObject({ consumed: true });
  });
  it.each([null, memberId])('refuses missing or wrong immutable creator %s', async (original) => {
    const { db } = createFakeDatabase(snapshot([upload]));
    await expect(
      findUploadReceipt(workspaceId, db, actor, uploadId, async () => original)
    ).rejects.toMatchObject({ code: 'attachment_not_found' });
  });
  it('does not substitute current membership for historical receipt authority', async () => {
    const { db } = createFakeDatabase(snapshot([upload]));
    await expect(findUploadReceipt(workspaceId, db, actor, uploadId)).rejects.toMatchObject({
      code: 'attachment_not_found',
    });
  });
  it('does not call owner reader if no reservation exists', async () => {
    const { db } = createFakeDatabase(snapshot([]));
    const owner = jest.fn(async () => actorUserId);
    await expect(findUploadReceipt(workspaceId, db, actor, uploadId, owner)).rejects.toMatchObject({
      code: 'attachment_not_found',
    });
    expect(owner).not.toHaveBeenCalled();
  });
  it('maps a failed immutable creator read to an unavailable receipt', async () => {
    const { db } = createFakeDatabase(snapshot([upload]));
    await expect(
      findUploadReceipt(workspaceId, db, actor, uploadId, async () => {
        throw new Error('synthetic provider failure');
      })
    ).rejects.toMatchObject({ code: 'attachment_unavailable' });
  });
  it.each([0n, -1n, 9007199254740992n])(
    'refuses unsafe reserved size %s',
    async (declaredByteSize) => {
      const { db } = createFakeDatabase(snapshot([{ ...upload, declaredByteSize }]));
      await expect(
        findUploadReceipt(workspaceId, db, actor, uploadId, async () => actorUserId)
      ).rejects.toMatchObject({ code: 'attachment_not_found' });
    }
  );
});

describe('staged attachment Hono routes', () => {
  it('leaves the actual host gate off and rejects incomplete policy at route construction', () => {
    expect(INBOX_ATTACHMENTS_ENABLED).toBe(false);
    expect(() => fakeRoute([], { policy: { downloadUrlTtlSeconds: 90 } })).toThrow(
      'attachment_policy_invalid'
    );
  });
  it('uses original request headers on final receipt authority check and returns private strict response', async () => {
    const getSessionUser = jest.fn(async (headers: Headers) => {
      expect(headers.get('x-synthetic-request')).toBe('receipt');
      return session;
    });
    const { app } = fakeRoute(snapshot([upload]), { getSessionUser, storage: null, policy: null });
    const response = await app.request(receiptPath, {
      headers: { 'x-synthetic-request': 'receipt' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toMatchObject({ uploadId, workspaceId, consumed: false });
    expect(getSessionUser).toHaveBeenCalledTimes(2);
  });
  it('refuses initial missing session and unknown workspace before database or signer', async () => {
    const first = fakeRoute([], { getSessionUser: async () => null });
    await refusal(await first.app.request(downloadPath), 401, 'unauthorized');
    const second = fakeRoute([], { findMembership: async () => null });
    await refusal(await second.app.request(receiptPath), 404, 'workspace_not_found');
    expect(first.calls).toHaveLength(0);
    expect(second.calls).toHaveLength(0);
  });
  it.each([`${base}/invalid/url`, `${base}/uploads/invalid`])(
    'maps invalid bound parameters without querying %s',
    async (path) => {
      const { app, calls } = fakeRoute([]);
      await refusal(await app.request(path), 422, 'validation_failed');
      expect(calls).toHaveLength(0);
    }
  );
  it.each([{ storage: null }, { policy: null }])(
    'never signs without approved store and policy',
    async (overrides) => {
      const { app, fake, calls } = fakeRoute([], overrides);
      await refusal(await app.request(downloadPath), 503, 'service_unavailable');
      expect(fake.signCalls).toHaveLength(0);
      expect(calls).toHaveLength(0);
    }
  );
  it('returns private 403 on revoked live role and never signs', async () => {
    const { app, fake } = fakeRoute([[{ status: WorkspaceStatus.ACTIVE }], [{ role: 'retired' }]]);
    await refusal(await app.request(downloadPath), 403, 'forbidden');
    expect(fake.signCalls).toHaveLength(0);
  });
  it('returns private 404 when immutable receipt proof cannot bind to this account', async () => {
    const { app } = fakeRoute(snapshot([upload]), { receiptOwnerReader: async () => memberId });
    await refusal(await app.request(receiptPath), 404, 'attachment_not_found');
  });
  it('refuses a session that disappears after the receipt snapshot', async () => {
    const getSessionUser = jest.fn().mockResolvedValueOnce(session).mockResolvedValueOnce(null);
    const { app } = fakeRoute(snapshot([upload]), { getSessionUser });
    await refusal(await app.request(receiptPath), 401, 'unauthorized');
  });
  it('maps final auth lookup failure to generic unavailable', async () => {
    const getSessionUser = jest
      .fn()
      .mockResolvedValueOnce(session)
      .mockRejectedValueOnce(new Error('synthetic provider failure'));
    const { app } = fakeRoute(snapshot([upload]), { getSessionUser });
    await refusal(await app.request(receiptPath), 503, 'service_unavailable');
  });
  it('refuses malformed database receipt projection rather than sending a partial DTO', async () => {
    const { app } = fakeRoute(snapshot([{ ...upload, kind: 'bad kind' }]));
    await refusal(await app.request(receiptPath), 503, 'service_unavailable');
  });
  it('signs only row-owned key and returns a private no-store download without storage fields', async () => {
    const { app, fake } = fakeRoute([...snapshot([attachment]), ...snapshot([attachment])]);
    const response = await app.request(downloadPath);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(body).toEqual({
      workspaceId,
      attachmentId,
      url: expect.stringMatching(/^https:\/\/objects\.example\.test\//),
      expiresAt: '2031-05-05T10:01:30.000Z',
      kind: 'image',
      contentType: 'image/png',
      fileName: 'test.png',
      byteSize: 20,
    });
    expect(fake.signCalls).toEqual([
      expect.objectContaining({
        key,
        disposition: 'attachment',
        expiresInSeconds: 90,
        expiresNoLaterThan: new Date('2031-05-05T10:01:30.000Z'),
      }),
    ]);
  });
  it('runs final original account lookup after the second download snapshot', async () => {
    const getSessionUser = jest
      .fn()
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(session)
      .mockResolvedValueOnce(null);
    const { app, fake } = fakeRoute([...snapshot([attachment]), ...snapshot([attachment])], {
      getSessionUser,
    });
    await refusal(await app.request(downloadPath), 401, 'unauthorized');
    expect(fake.signCalls).toHaveLength(1);
    expect(getSessionUser).toHaveBeenCalledTimes(3);
  });
});

function downloadCase(
  options: {
    fresh?: typeof attachment;
    now?: () => Date;
    signal?: AbortSignal;
    storage?: AttachmentStorage;
    recheckSessionActor?: () => Promise<boolean>;
  } = {}
) {
  const { db } = createFakeDatabase([
    ...snapshot([attachment]),
    ...snapshot([options.fresh ?? attachment]),
  ]);
  const fake = createFakeAttachmentStorage();
  const result = issueAttachmentDownloadUrl({
    workspaceId,
    attachmentId,
    db,
    actor,
    policy,
    storage: options.storage ?? fake.storage,
    now: options.now ?? (() => now),
    signal: options.signal,
    recheckSessionActor: options.recheckSessionActor ?? (async () => true),
  });
  return { result, fake };
}

describe('download signer boundary', () => {
  it.each([
    { messageId: uploadId },
    { version: 2 },
    { storagePath: `${workspaceId}/other` },
    { kind: 'file' },
    { fileName: 'other.png' },
    { contentType: 'text/plain' },
    { byteSize: 21n },
  ])('refuses changed copied row %p after signing', async (change) => {
    const { result, fake } = downloadCase({ fresh: { ...attachment, ...change } });
    await expect(result).rejects.toMatchObject({ code: 'attachment_not_found' });
    expect(fake.signCalls).toHaveLength(1);
  });
  it.each([null, new Date(NaN)])('refuses malformed signer expiry', async (expiresAt) => {
    const fake = createFakeAttachmentStorage();
    const storage = {
      ...fake.storage,
      createDownloadUrl: async () => ({
        url: `${policy.downloadUrlOrigin}/object`,
        expiresAt: expiresAt as Date,
      }),
    };
    await expect(downloadCase({ storage }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
  });
  it.each([
    'not a URL',
    'https://foreign.example.test/object',
    'https://user@objects.example.test/object',
  ])('refuses unsafe signer URL %s', async (url) => {
    const fake = createFakeAttachmentStorage();
    const storage = {
      ...fake.storage,
      createDownloadUrl: async () => ({ url, expiresAt: new Date(now.getTime() + 90_000) }),
    };
    await expect(downloadCase({ storage }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
  });
  it.each([0, 90_001])('refuses expired or excessive signer duration %s', async (duration) => {
    const fake = createFakeAttachmentStorage();
    const storage = {
      ...fake.storage,
      createDownloadUrl: async () => ({
        url: `${policy.downloadUrlOrigin}/object`,
        expiresAt: new Date(now.getTime() + duration),
      }),
    };
    await expect(downloadCase({ storage }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
  });
  it('maps provider failure and malformed clock to safe rejection', async () => {
    const fake = createFakeAttachmentStorage();
    fake.state.signFailure = 'synthetic provider failure';
    await expect(downloadCase({ storage: fake.storage }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
    const invalid = downloadCase({ now: () => new Date(NaN) });
    await expect(invalid.result).rejects.toMatchObject({ code: 'attachment_unavailable' });
    expect(invalid.fake.signCalls).toHaveLength(0);
  });
  it('rejects a retired session before second snapshot and recheck failure after it', async () => {
    await expect(downloadCase({ recheckSessionActor: async () => false }).result).rejects.toThrow(
      'unauthorized'
    );
    const recheckSessionActor = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockRejectedValueOnce(new Error('synthetic provider failure'));
    await expect(downloadCase({ recheckSessionActor }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
  });
  it('does not start an already-aborted signer and discards a signer that ignored abort', async () => {
    const before = new AbortController();
    before.abort();
    const invalid = downloadCase({ signal: before.signal });
    await expect(invalid.result).rejects.toMatchObject({ code: 'attachment_unavailable' });
    expect(invalid.fake.signCalls).toHaveLength(0);
    const during = new AbortController();
    const fake = createFakeAttachmentStorage();
    const storage = {
      ...fake.storage,
      async createDownloadUrl(input: Parameters<AttachmentStorage['createDownloadUrl']>[0]) {
        during.abort();
        return fake.storage.createDownloadUrl(input);
      },
    };
    await expect(downloadCase({ storage, signal: during.signal }).result).rejects.toMatchObject({
      code: 'attachment_unavailable',
    });
  });
  it('rechecks time after the signer and refuses an expired or invalid final clock', async () => {
    for (const end of [new Date(now.getTime() + 90_000), new Date(NaN)]) {
      const clock = jest.fn().mockReturnValueOnce(now).mockReturnValueOnce(end);
      await expect(downloadCase({ now: clock }).result).rejects.toMatchObject({
        code: 'attachment_unavailable',
      });
    }
  });
});

describe('expiry cleanup with synthetic exclusive leases', () => {
  function setup(
    results: unknown[],
    options: {
      lease?: AttachmentObjectOwnership;
      signal?: AbortSignal;
      omitLease?: boolean;
      batchSize?: number;
    } = {}
  ) {
    const { db, calls } = createFakeDatabase(results);
    const fake = createFakeAttachmentStorage([key]);
    const run = () =>
      cleanupExpiredUploads({
        db,
        storage: fake.storage,
        now,
        batchSize: options.batchSize ?? 10,
        objectOwnership: options.omitLease ? undefined : (options.lease ?? fake.objectOwnership),
        signal: options.signal,
      });
    return { run, fake, calls };
  }
  it('rejects invalid bounds before database and treats an empty candidate result as no work', async () => {
    const invalid = setup([], { batchSize: 0 });
    await expect(invalid.run()).rejects.toThrow('batch_size_invalid');
    expect(invalid.calls).toHaveLength(0);
    await expect(setup([[]]).run()).resolves.toEqual({
      removed: 0,
      skipped: 0,
      failed: 0,
      aborted: false,
    });
  });
  it('requires exact exclusive lease, unconsumed locked row and no shared reference, releases after delete and transaction', async () => {
    const release = jest.fn(async () => undefined);
    const acquireExclusiveUploadObject = jest.fn(async (scope: AttachmentObjectScope) => ({
      ...scope,
      release,
    }));
    const s = setup([[candidate], [{ key }], [], [{ id: uploadId }]], {
      lease: { acquireExclusiveUploadObject },
    });
    await expect(s.run()).resolves.toEqual({ removed: 1, skipped: 0, failed: 0, aborted: false });
    expect(acquireExclusiveUploadObject).toHaveBeenCalledWith(candidate);
    expect(release).toHaveBeenCalledTimes(1);
    expect(s.fake.objects.has(key)).toBe(false);
    expect(s.fake.deleteCalls).toEqual([key]);
    expect(argsOf(s.calls, 'limit')).toEqual([[10], [1]]);
    expect(argsOf(s.calls, 'for')).toEqual([['update', { skipLocked: true }]]);
    expect(argsOf(s.calls, 'delete')).toEqual([[inboxAttachmentUploads]]);
  });
  it('skips missing exclusive proof and rejects foreign key before any storage operation', async () => {
    const s = setup([[{ ...candidate, key: 'other/key' }, candidate]], { omitLease: true });
    await expect(s.run()).resolves.toEqual({ removed: 0, skipped: 1, failed: 1, aborted: false });
    expect(s.fake.deleteCalls).toEqual([]);
  });
  it.each(['missing', 'failed', 'wrong-workspace', 'wrong-upload', 'wrong-key'] as const)(
    'never deletes when lease is %s',
    async (kind) => {
      const release = jest.fn(async () => undefined);
      const acquireExclusiveUploadObject = async (scope: AttachmentObjectScope) => {
        if (kind === 'missing') return null;
        if (kind === 'failed') throw new Error('synthetic provider failure');
        return {
          ...scope,
          workspaceId: kind === 'wrong-workspace' ? memberId : scope.workspaceId,
          uploadId: kind === 'wrong-upload' ? memberId : scope.uploadId,
          key: kind === 'wrong-key' ? 'wrong' : scope.key,
          release,
        };
      };
      const s = setup([[candidate]], { lease: { acquireExclusiveUploadObject } });
      await expect(s.run()).resolves.toMatchObject({
        removed: 0,
        failed: kind === 'failed' ? 1 : 0,
        skipped: kind === 'failed' ? 0 : 1,
      });
      expect(s.fake.deleteCalls).toEqual([]);
      expect(release).toHaveBeenCalledTimes(kind.startsWith('wrong') ? 1 : 0);
    }
  );
  it.each([{ row: [] }, { row: [{ key: 'changed' }] }])(
    'skips stale, consumed or replaced locked row',
    async ({ row }) => {
      const s = setup([[candidate], row]);
      await expect(s.run()).resolves.toMatchObject({ skipped: 1, removed: 0 });
      expect(s.fake.deleteCalls).toEqual([]);
    }
  );
  it('skips any shared message attachment even with a claimed exclusive lease', async () => {
    const s = setup([[candidate], [{ key }], [{ id: attachmentId }]]);
    await expect(s.run()).resolves.toMatchObject({ skipped: 1, removed: 0 });
    expect(s.fake.deleteCalls).toEqual([]);
  });
  it('fails safely on provider delete failure before removing database row', async () => {
    const s = setup([[candidate], [{ key }], []]);
    s.fake.state.deleteFailureKeys.add(key);
    await expect(s.run()).resolves.toMatchObject({ failed: 1, removed: 0 });
    expect(s.fake.objects.has(key)).toBe(true);
    expect(argsOf(s.calls, 'delete')).toHaveLength(0);
  });
  it('reports retired row after idempotent object deletion and failures releasing lease', async () => {
    const release = jest.fn(async () => {
      throw new Error('synthetic failure');
    });
    const s = setup([[candidate], [{ key }], [], []], {
      lease: { acquireExclusiveUploadObject: async (scope) => ({ ...scope, release }) },
    });
    await expect(s.run()).resolves.toMatchObject({ failed: 2, removed: 0 });
    expect(s.fake.deleteCalls).toEqual([key]);
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('does no object work on abort before acquisition or abort during exclusive acquisition', async () => {
    const before = new AbortController();
    before.abort();
    const s = setup([[candidate]], { signal: before.signal });
    await expect(s.run()).resolves.toMatchObject({ aborted: true, removed: 0 });
    expect(s.fake.deleteCalls).toEqual([]);
    const during = new AbortController();
    const release = jest.fn(async () => undefined);
    const t = setup([[candidate]], {
      signal: during.signal,
      lease: {
        acquireExclusiveUploadObject: async (scope) => {
          during.abort();
          return { ...scope, release };
        },
      },
    });
    await expect(t.run()).resolves.toMatchObject({ aborted: true, removed: 0, skipped: 1 });
    expect(t.fake.deleteCalls).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
