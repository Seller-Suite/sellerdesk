import {
  ApiError,
  AttachmentResponseMismatchError,
  ATTACHMENT_RESPONSE_MISMATCH_MESSAGE,
  createInboxAttachmentsClient,
  getInboxAttachmentDownloadUrl as fetchDownloadUrl,
  type InboxAttachmentsClient,
  type AttachmentRequestOptions,
  getInboxAttachmentUploadReceipt,
} from '../src';
import { WORKSPACE_ID } from './utils/orderFixtures';

const ATTACHMENT_ID = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const OTHER_ID = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1';
const OTHER_WORKSPACE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const TEST_POLICY = {
  downloadUrlOrigin: 'https://objects.example.test',
  downloadUrlTtlSeconds: 90,
};
const fixedNow = () => Date.parse('2031-05-05T10:00:00.000Z');
function getInboxAttachmentDownloadUrl(
  client: InboxAttachmentsClient,
  scope: { workspaceId: string; attachmentId: string },
  options: AttachmentRequestOptions = {}
) {
  return fetchDownloadUrl(client, { ...scope, policy: TEST_POLICY }, { ...options, now: fixedNow });
}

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

type FetchCall = [RequestInfo | URL, RequestInit?];

/** Builds a client around a synthetic response and records the request it sent. */
function createClient(response: Response) {
  const fetchMock = jest.fn<Promise<Response>, FetchCall>(async () => response);
  return {
    client: createInboxAttachmentsClient('http://api.test', { fetch: fetchMock }),
    fetchMock,
  };
}

describe('getInboxAttachmentDownloadUrl', () => {
  it('asks only for this attachment in this workspace, bypasses caches and validates the answer', async () => {
    const { client, fetchMock } = createClient(Response.json(download));
    const controller = new AbortController();
    await expect(
      getInboxAttachmentDownloadUrl(
        client,
        { workspaceId: WORKSPACE_ID, attachmentId: ATTACHMENT_ID },
        { signal: controller.signal }
      )
    ).resolves.toEqual(download);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/attachments/${ATTACHMENT_ID}/url`
    );
    expect(new URL(String(url)).search).toBe('');
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store', signal: controller.signal });
  });

  it('refuses a malformed id before any request is sent', async () => {
    const { client, fetchMock } = createClient(Response.json(download));
    await expect(
      getInboxAttachmentDownloadUrl(client, { workspaceId: WORKSPACE_ID, attachmentId: 'nope' })
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([403, 404, 422, 503])('throws an ApiError for a %i answer', async (status) => {
    const { client } = createClient(
      Response.json({ error: { code: 'x', message: 'nope' } }, { status })
    );
    await expect(
      getInboxAttachmentDownloadUrl(client, {
        workspaceId: WORKSPACE_ID,
        attachmentId: ATTACHMENT_ID,
      })
    ).rejects.toMatchObject({ status });
    await expect(
      getInboxAttachmentDownloadUrl(client, {
        workspaceId: WORKSPACE_ID,
        attachmentId: ATTACHMENT_ID,
      })
    ).rejects.toBeInstanceOf(ApiError);
  });

  it('refuses an answer about another attachment, another workspace, an extra field or a bad URL', async () => {
    const scope = { workspaceId: WORKSPACE_ID, attachmentId: ATTACHMENT_ID };
    const wrongAttachment = createClient(Response.json({ ...download, attachmentId: OTHER_ID }));
    await expect(getInboxAttachmentDownloadUrl(wrongAttachment.client, scope)).rejects.toThrow(
      new AttachmentResponseMismatchError()
    );
    const wrongWorkspace = createClient(
      Response.json({ ...download, workspaceId: OTHER_WORKSPACE_ID })
    );
    await expect(getInboxAttachmentDownloadUrl(wrongWorkspace.client, scope)).rejects.toThrow(
      ATTACHMENT_RESPONSE_MISMATCH_MESSAGE
    );
    for (const body of [
      { ...download, storagePath: 'w/a/b' },
      { ...download, url: 'javascript:alert(1)' },
    ]) {
      const { client } = createClient(Response.json(body));
      await expect(getInboxAttachmentDownloadUrl(client, scope)).rejects.toThrow();
    }
  });

  it.each([
    { url: 'https://foreign.example.test/file' },
    { url: 'https://user:pass@objects.example.test/file' },
    { url: 'http://objects.example.test/file' },
    { expiresAt: '2031-05-05T10:01:30.001Z' },
    { expiresAt: '2031-05-05T10:00:00.000Z' },
  ])('rejects a wrong origin, credentials or invalid signed expiry %p', async (change) => {
    const { client } = createClient(Response.json({ ...download, ...change }));
    await expect(
      getInboxAttachmentDownloadUrl(client, {
        workspaceId: WORKSPACE_ID,
        attachmentId: ATTACHMENT_ID,
      })
    ).rejects.toThrow();
  });

  it('accepts the same ids in another letter case', async () => {
    const { client } = createClient(
      Response.json({ ...download, attachmentId: ATTACHMENT_ID.toUpperCase() })
    );
    await expect(
      getInboxAttachmentDownloadUrl(client, {
        workspaceId: WORKSPACE_ID,
        attachmentId: ATTACHMENT_ID,
      })
    ).resolves.toMatchObject({ url: download.url });
  });

  it('passes an abort through so an abandoned request rejects', async () => {
    const controller = new AbortController();
    const fetchMock = jest.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError'))
          );
        })
    );
    const client = createInboxAttachmentsClient('http://api.test', { fetch: fetchMock });
    const pending = getInboxAttachmentDownloadUrl(
      client,
      { workspaceId: WORKSPACE_ID, attachmentId: ATTACHMENT_ID },
      { signal: controller.signal }
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('getInboxAttachmentUploadReceipt', () => {
  it('reads one upload receipt for this workspace, bypassing caches', async () => {
    const { client, fetchMock } = createClient(Response.json(receipt));
    await expect(
      getInboxAttachmentUploadReceipt(client, {
        workspaceId: WORKSPACE_ID,
        uploadId: ATTACHMENT_ID,
      })
    ).resolves.toEqual(receipt);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${WORKSPACE_ID}/inbox/attachments/uploads/${ATTACHMENT_ID}`
    );
    expect(init).toMatchObject({ method: 'GET', cache: 'no-store' });
  });

  it('refuses another upload, another workspace and a non-success answer', async () => {
    const scope = { workspaceId: WORKSPACE_ID, uploadId: ATTACHMENT_ID };
    await expect(
      getInboxAttachmentUploadReceipt(
        createClient(Response.json({ ...receipt, uploadId: OTHER_ID })).client,
        scope
      )
    ).rejects.toBeInstanceOf(AttachmentResponseMismatchError);
    await expect(
      getInboxAttachmentUploadReceipt(
        createClient(Response.json({ ...receipt, workspaceId: OTHER_WORKSPACE_ID })).client,
        scope
      )
    ).rejects.toBeInstanceOf(AttachmentResponseMismatchError);
    await expect(
      getInboxAttachmentUploadReceipt(
        createClient(
          Response.json({ error: { code: 'attachment_not_found', message: 'x' } }, { status: 404 })
        ).client,
        scope
      )
    ).rejects.toMatchObject({ status: 404 });
  });
});
