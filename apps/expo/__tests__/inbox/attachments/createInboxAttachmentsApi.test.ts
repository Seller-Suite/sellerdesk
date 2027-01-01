import { ApiError, AttachmentResponseMismatchError } from '@repo/api-client';

import { createInboxAttachmentsApi } from '@/inbox/attachments/createInboxAttachmentsApi';

import {
  ATTACHMENT_WORKSPACE_ID,
  ATTACHMENT_TEST_POLICY,
  attachmentTestNow,
  buildDownloadUrl,
} from '../../utils/fakeAttachments';
import { uuid } from '../../utils/fakeInboxServer';

const BASE_URL = 'http://api.test';
const ATTACHMENT_ID = uuid(601);
const OTHER_ATTACHMENT_ID = uuid(602);
const OTHER_WORKSPACE_ID = uuid(502);

// Builds the attachment API for one workspace around a fake fetch; each call gets a fresh response, since a body is read once.
function createApi(respond: () => Response, workspaceId = ATTACHMENT_WORKSPACE_ID) {
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    respond()
  );
  const api = createInboxAttachmentsApi(BASE_URL, workspaceId, ATTACHMENT_TEST_POLICY, {
    fetch: fetchMock,
    now: attachmentTestNow,
  });
  return { api, fetchMock };
}

describe('createInboxAttachmentsApi', () => {
  it('asks for one attachment in its workspace, with no-store and the caller signal, and returns the answer', async () => {
    const { api, fetchMock } = createApi(() => Response.json(buildDownloadUrl(ATTACHMENT_ID)));
    const controller = new AbortController();

    await expect(
      api.loadDownloadUrl(ATTACHMENT_ID, { signal: controller.signal })
    ).resolves.toEqual(buildDownloadUrl(ATTACHMENT_ID));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(url)).pathname).toBe(
      `/api/workspaces/${ATTACHMENT_WORKSPACE_ID}/inbox/attachments/${ATTACHMENT_ID}/url`
    );
    expect(init?.method).toBe('GET');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBe(controller.signal);
  });

  it('scopes each request to the workspace it was bound to, never to another', async () => {
    const { api, fetchMock } = createApi(
      () => Response.json(buildDownloadUrl(ATTACHMENT_ID, { workspaceId: OTHER_WORKSPACE_ID })),
      OTHER_WORKSPACE_ID
    );

    await api.loadDownloadUrl(ATTACHMENT_ID);

    expect(new URL(String(fetchMock.mock.calls[0]![0])).pathname).toBe(
      `/api/workspaces/${OTHER_WORKSPACE_ID}/inbox/attachments/${ATTACHMENT_ID}/url`
    );
  });

  it('refuses an answer that names another attachment', async () => {
    const { api } = createApi(() =>
      Response.json(buildDownloadUrl(OTHER_ATTACHMENT_ID, { attachmentId: OTHER_ATTACHMENT_ID }))
    );

    await expect(api.loadDownloadUrl(ATTACHMENT_ID)).rejects.toBeInstanceOf(
      AttachmentResponseMismatchError
    );
  });

  it.each([
    [403, 'forbidden'],
    [404, 'attachment_not_found'],
    [503, 'service_unavailable'],
  ])('surfaces a %i refusal as an ApiError with its code', async (status, code) => {
    const { api } = createApi(() =>
      Response.json({ error: { code, message: 'Server text.' } }, { status })
    );

    const error: unknown = await api
      .loadDownloadUrl(ATTACHMENT_ID)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code });
  });

  it('rejects a malformed attachment id before anything is sent', async () => {
    const { api, fetchMock } = createApi(() => Response.json(buildDownloadUrl(ATTACHMENT_ID)));

    await expect(api.loadDownloadUrl('not-a-uuid')).rejects.toBeDefined();

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
