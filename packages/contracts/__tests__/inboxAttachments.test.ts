import {
  inboxAttachmentDownloadRequestSchema,
  inboxAttachmentDownloadUrlSchema,
  inboxAttachmentIdParamSchema,
  inboxAttachmentUploadIdParamSchema,
  inboxAttachmentUploadReceiptRequestSchema,
  inboxAttachmentUploadReceiptSchema,
  isApprovedPrivateAttachmentUrl,
  isFreshAttachmentDownload,
  isPrivateAttachmentHttpsUrl,
} from '../src';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const ATTACHMENT_ID = '22222222-2222-4222-8222-222222222222';

const download = {
  workspaceId: WORKSPACE_ID,
  attachmentId: ATTACHMENT_ID,
  url: 'https://objects.example.test/private/object?signature=abc',
  expiresAt: '2031-05-05T10:01:30.000Z',
  kind: 'image',
  contentType: 'image/png',
  fileName: 'receipt.png',
  byteSize: 2048,
};

const receipt = {
  workspaceId: WORKSPACE_ID,
  uploadId: ATTACHMENT_ID,
  kind: 'image',
  status: 'pending',
  declaredContentType: 'image/png',
  declaredByteSize: 4096,
  expiresAt: '2031-05-05T10:00:00.000Z',
  consumed: false,
};

describe('inboxAttachmentDownloadUrlSchema', () => {
  it('accepts the whole public projection and nullable metadata', () => {
    expect(inboxAttachmentDownloadUrlSchema.parse(download)).toEqual(download);
    expect(
      inboxAttachmentDownloadUrlSchema.parse({
        ...download,
        contentType: null,
        fileName: null,
        byteSize: null,
      })
    ).toMatchObject({ contentType: null, fileName: null, byteSize: null });
  });

  it.each([
    ['plain HTTP', { url: 'http://objects.example.test/file' }],
    ['user credentials', { url: 'https://a:b@objects.example.test/file' }],
    ['empty userinfo', { url: 'https://@objects.example.test/file' }],
    ['fragment', { url: 'https://objects.example.test/file#secret' }],
    ['empty fragment', { url: 'https://objects.example.test/file#' }],
    ['a javascript URL', { url: 'javascript:alert(1)' }],
    ['a data URL', { url: 'data:text/plain;base64,AAAA' }],
    ['a file URL', { url: 'file:///etc/passwd' }],
    ['a relative URL', { url: '/private/object' }],
    ['an over-long URL', { url: `https://objects.example.test/${'a'.repeat(4100)}` }],
    ['an unknown kind', { kind: 'executable' }],
    ['a negative size', { byteSize: -1 }],
    ['a fractional size', { byteSize: 1.5 }],
    ['an over-long file name', { fileName: 'a'.repeat(256) }],
    ['an empty file name', { fileName: '' }],
    ['a non-uuid id', { attachmentId: 'abc' }],
    ['a non-ISO expiry', { expiresAt: 'tomorrow' }],
  ])('refuses %s', (_label, change) => {
    expect(inboxAttachmentDownloadUrlSchema.safeParse({ ...download, ...change }).success).toBe(
      false
    );
  });

  it.each(['storagePath', 'storageKey', 'bucket', 'providerMediaId', 'copyStatus'])(
    'refuses a smuggled %s field',
    (field) => {
      expect(
        inboxAttachmentDownloadUrlSchema.safeParse({ ...download, [field]: 'x' }).success
      ).toBe(false);
    }
  );
});

describe('inboxAttachmentUploadReceiptSchema', () => {
  it('accepts every upload state and refuses others, and any storage key', () => {
    for (const status of ['pending', 'validated', 'rejected', 'consumed']) {
      expect(inboxAttachmentUploadReceiptSchema.safeParse({ ...receipt, status }).success).toBe(
        true
      );
    }
    expect(
      inboxAttachmentUploadReceiptSchema.safeParse({ ...receipt, status: 'queued' }).success
    ).toBe(false);
    expect(
      inboxAttachmentUploadReceiptSchema.safeParse({ ...receipt, storagePath: 'a/b' }).success
    ).toBe(false);
    expect(
      inboxAttachmentUploadReceiptSchema.safeParse({ ...receipt, declaredByteSize: 0 }).success
    ).toBe(false);
  });
});

describe('request and parameter schemas', () => {
  it('accept only ids and refuse any extra request field', () => {
    expect(
      inboxAttachmentDownloadRequestSchema.safeParse({ attachmentId: ATTACHMENT_ID }).success
    ).toBe(true);
    expect(
      inboxAttachmentDownloadRequestSchema.safeParse({
        attachmentId: ATTACHMENT_ID,
        workspaceId: WORKSPACE_ID,
      }).success
    ).toBe(false);
    expect(inboxAttachmentDownloadRequestSchema.safeParse({ attachmentId: 'x' }).success).toBe(
      false
    );
    expect(
      inboxAttachmentUploadReceiptRequestSchema.safeParse({ uploadId: ATTACHMENT_ID }).success
    ).toBe(true);
    expect(inboxAttachmentUploadReceiptRequestSchema.safeParse({ uploadId: 'x' }).success).toBe(
      false
    );
  });

  it('require a workspace id and one id in the path', () => {
    expect(
      inboxAttachmentIdParamSchema.safeParse({
        workspaceId: WORKSPACE_ID,
        attachmentId: ATTACHMENT_ID,
      }).success
    ).toBe(true);
    expect(inboxAttachmentIdParamSchema.safeParse({ attachmentId: ATTACHMENT_ID }).success).toBe(
      false
    );
    expect(
      inboxAttachmentUploadIdParamSchema.safeParse({ workspaceId: WORKSPACE_ID, uploadId: 'x' })
        .success
    ).toBe(false);
  });
});

describe('private attachment hand-off validators', () => {
  const origin = 'https://objects.example.test';
  const now = Date.parse('2031-05-05T10:00:00.000Z');
  const policy = { downloadUrlOrigin: origin, downloadUrlTtlSeconds: 90 };

  it('accepts HTTPS signed query data and the inclusive maximum raw URL length', () => {
    expect(isPrivateAttachmentHttpsUrl(download.url)).toBe(true);
    expect(isPrivateAttachmentHttpsUrl(`${origin}/${'a'.repeat(4096 - origin.length - 1)}`)).toBe(
      true
    );
    expect(isPrivateAttachmentHttpsUrl(`${origin}/${'a'.repeat(4097 - origin.length - 1)}`)).toBe(
      false
    );
  });

  it.each([
    '',
    'not a URL',
    'https:///objects.example.test/file',
    'HTTPS://objects.example.test/file',
    'https://objects.example.test\\file',
    'https://objects.example.test/file with space',
    'https://objects.example.test/file\t',
    'https://objects.example.test/file\u200b',
    'https://@objects.example.test/file',
    'https://objects.example.test/file#',
    'http://objects.example.test/file',
  ])('rejects unsafe raw URL %j', (url) => {
    expect(isPrivateAttachmentHttpsUrl(url)).toBe(false);
  });

  it('requires an exact canonical HTTPS origin and rejects equivalent noncanonical origins', () => {
    expect(isApprovedPrivateAttachmentUrl(download.url, origin)).toBe(true);
    expect(isApprovedPrivateAttachmentUrl(download.url, `${origin}:443`)).toBe(false);
    expect(isApprovedPrivateAttachmentUrl(download.url, `${origin}/`)).toBe(false);
    expect(isApprovedPrivateAttachmentUrl(download.url, `${origin}/private`)).toBe(false);
    expect(isApprovedPrivateAttachmentUrl(download.url, 'https://OBJECTS.example.test')).toBe(
      false
    );
    expect(isApprovedPrivateAttachmentUrl(download.url, 'http://objects.example.test')).toBe(false);
    expect(isApprovedPrivateAttachmentUrl(download.url, 'https://foreign.example.test')).toBe(
      false
    );
    expect(isApprovedPrivateAttachmentUrl('not a URL', origin)).toBe(false);
  });

  it('accepts only the current time window, including its exact upper edge', () => {
    expect(isFreshAttachmentDownload('2031-05-05T10:00:00.001Z', now, policy)).toBe(true);
    expect(isFreshAttachmentDownload(download.expiresAt, now, policy)).toBe(true);
    expect(isFreshAttachmentDownload('2031-05-05T10:00:00.000Z', now, policy)).toBe(false);
    expect(isFreshAttachmentDownload('2031-05-05T09:59:59.999Z', now, policy)).toBe(false);
    expect(isFreshAttachmentDownload('2031-05-05T10:01:30.001Z', now, policy)).toBe(false);
    expect(isFreshAttachmentDownload('2031-05-05 10:00:01', now, policy)).toBe(false);
    expect(isFreshAttachmentDownload('invalid', now, policy)).toBe(false);
  });

  it.each([0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid policy duration %s',
    (downloadUrlTtlSeconds) => {
      expect(
        isFreshAttachmentDownload(download.expiresAt, now, { ...policy, downloadUrlTtlSeconds })
      ).toBe(false);
    }
  );

  it.each([NaN, Infinity, -Infinity])('rejects nonfinite clock %s', (clock) => {
    expect(isFreshAttachmentDownload(download.expiresAt, clock, policy)).toBe(false);
  });
});
