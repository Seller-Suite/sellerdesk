import { ApiError, AttachmentResponseMismatchError } from '@repo/api-client';
import type { InboxAttachmentDownloadUrl } from '@repo/contracts';
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { useAttachmentDownload } from '@/inbox/attachments/useAttachmentDownload';
import type { AttachmentDownloadFailure } from '@/inbox/attachments/types';

import {
  SIGNED_URL_MARKER,
  buildDownloadUrl,
  buildAttachmentScope,
  ATTACHMENT_TEST_POLICY,
  attachmentTestNow,
} from '../../utils/fakeAttachments';
import { uuid } from '../../utils/fakeInboxServer';

const ATTACHMENT_ID = uuid(801);
const OTHER_ID = uuid(802);
const SIGNED_URL = `https://files.example.test/TEST-ONLY/${SIGNED_URL_MARKER}?expires=1`;
const STALE_URL = `https://files.example.test/TEST-ONLY/${SIGNED_URL_MARKER}/stale`;
const FRESH_URL = `https://files.example.test/TEST-ONLY/${SIGNED_URL_MARKER}/fresh`;

type LoadCall = [string, { signal?: AbortSignal }?];
type Loader = jest.Mock<Promise<InboxAttachmentDownloadUrl>, LoadCall>;

// A promise the test settles by hand, so it controls when an answer lands.
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// Lets pending promise callbacks run, so a late answer has its chance to land inside the test.
async function flush() {
  await act(async () => {
    await new Promise((settle) => setTimeout(settle, 0));
  });
}

// Renders the open hook with injected collaborators; the test reads its state through result.current.
async function renderDownloads(loadDownloadUrl: Loader, openUrl = jest.fn()) {
  return renderHook(() =>
    useAttachmentDownload({
      loadDownloadUrl,
      openUrl,
      scope: buildAttachmentScope([ATTACHMENT_ID, OTHER_ID]),
      policy: ATTACHMENT_TEST_POLICY,
      now: attachmentTestNow,
    })
  );
}

// Builds a loader that answers every request with the attachment it was asked for.
function answeringLoader(): Loader {
  return jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(async (attachmentId) =>
    buildDownloadUrl(attachmentId, { url: SIGNED_URL })
  );
}

describe('useAttachmentDownload', () => {
  it('opens the URL exactly once on success and reports the attachment opened', async () => {
    const loadDownloadUrl = answeringLoader();
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));

    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(loadDownloadUrl).toHaveBeenCalledWith(ATTACHMENT_ID, {
      signal: expect.any(AbortSignal),
    });
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(SIGNED_URL);
  });

  it('keeps the signed URL out of the hook result and its state, before and after a success', async () => {
    const pending = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(
      () => pending.promise
    );
    const { result } = await renderDownloads(loadDownloadUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));
    expect(JSON.stringify(result.current)).not.toContain(SIGNED_URL_MARKER);

    await act(async () => pending.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: SIGNED_URL })));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(JSON.stringify(result.current)).not.toContain(SIGNED_URL_MARKER);
  });

  it('marks the attachment loading until its URL arrives, and does not open it before', async () => {
    const pending = deferred<InboxAttachmentDownloadUrl>();
    const openUrl = jest.fn();
    const { result } = await renderDownloads(
      jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(() => pending.promise),
      openUrl
    );

    await act(async () => result.current.open(ATTACHMENT_ID));
    expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'loading' });
    expect(openUrl).not.toHaveBeenCalled();

    await act(async () => pending.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: SIGNED_URL })));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it('abandons the request when the same attachment is opened again, and drops the stale answer', async () => {
    const first = deferred<InboxAttachmentDownloadUrl>();
    const second = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));
    await act(async () => result.current.open(ATTACHMENT_ID));

    const firstSignal = loadDownloadUrl.mock.calls[0]![1]!.signal!;
    const secondSignal = loadDownloadUrl.mock.calls[1]![1]!.signal!;
    expect(firstSignal.aborted).toBe(true);
    expect(secondSignal.aborted).toBe(false);

    await act(async () => first.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: STALE_URL })));
    await flush();
    expect(openUrl).not.toHaveBeenCalled();
    expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'loading' });

    await act(async () => second.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: FRESH_URL })));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).toHaveBeenCalledWith(FRESH_URL);
  });

  it('abandons the request on unmount and never opens an answer that arrives later', async () => {
    const pending = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(
      () => pending.promise
    );
    const openUrl = jest.fn();
    const hook = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => hook.result.current.open(ATTACHMENT_ID));
    const signal = loadDownloadUrl.mock.calls[0]![1]!.signal!;
    await hook.unmount();
    expect(signal.aborted).toBe(true);

    await act(async () => pending.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: SIGNED_URL })));
    await flush();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('does nothing when an open is requested through a hook that has unmounted', async () => {
    const loadDownloadUrl = answeringLoader();
    const openUrl = jest.fn();
    const hook = await renderDownloads(loadDownloadUrl, openUrl);
    const { open } = hook.result.current;

    await hook.unmount();
    open(ATTACHMENT_ID);
    await flush();

    expect(loadDownloadUrl).not.toHaveBeenCalled();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('refuses an answer that names another attachment, and never opens it', async () => {
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(async () =>
      buildDownloadUrl(OTHER_ID, { url: SIGNED_URL })
    );
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));

    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({
        status: 'failed',
        failure: 'mismatch',
      })
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(result.current)).not.toContain(SIGNED_URL_MARKER);
  });

  it('accepts an answer whose attachment id differs from the request only in letter case', async () => {
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(async () =>
      buildDownloadUrl(ATTACHMENT_ID.toUpperCase(), { url: SIGNED_URL })
    );
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));

    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(openUrl).toHaveBeenCalledWith(SIGNED_URL);
  });

  it.each<[AttachmentDownloadFailure, unknown]>([
    ['denied', new ApiError(403, 'forbidden', 'Server text.')],
    ['notFound', new ApiError(404, 'attachment_not_found', 'Server text.')],
    ['unavailable', new ApiError(503, 'service_unavailable', 'Server text.')],
    ['unavailable', new ApiError(500, 'internal_error', 'Server text.')],
    ['network', new TypeError(`Network request failed for ${SIGNED_URL}`)],
    ['mismatch', new AttachmentResponseMismatchError()],
  ])('records a %s failure, keeps only its kind, and opens nothing', async (failure, error) => {
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(async () => {
      throw error;
    });
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));

    await waitFor(() =>
      failure === 'denied'
        ? expect(result.current.isDenied).toBe(true)
        : expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'failed', failure })
    );
    expect(openUrl).not.toHaveBeenCalled();
    expect(JSON.stringify(result.current)).not.toContain(SIGNED_URL_MARKER);
  });

  it('treats an abort that no newer open caused as no state at all, not as a failure', async () => {
    const loadDownloadUrl = jest.fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>(async () => {
      throw new DOMException('Aborted', 'AbortError');
    });
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));
    await flush();

    expect(result.current.downloads[ATTACHMENT_ID]).toBeUndefined();
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('reports a rejected open as unavailable and keeps none of the host error text', async () => {
    const openUrl = jest.fn(() => {
      throw new Error(`The browser blocked ${SIGNED_URL}`);
    });
    const loadDownloadUrl = answeringLoader();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));

    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({
        status: 'failed',
        failure: 'unavailable',
      })
    );
    expect(openUrl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result.current)).not.toContain(SIGNED_URL_MARKER);
  });

  it('retries a failed open by asking again, and opens on the second answer', async () => {
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockRejectedValueOnce(new ApiError(503, 'service_unavailable', 'Server text.'))
      .mockImplementationOnce(async (attachmentId) =>
        buildDownloadUrl(attachmentId, { url: SIGNED_URL })
      );
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({
        status: 'failed',
        failure: 'unavailable',
      })
    );

    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' })
    );
    expect(loadDownloadUrl).toHaveBeenCalledTimes(2);
    expect(openUrl).toHaveBeenCalledTimes(1);
  });

  it('opens each attachment on its own, so one attachment does not wait for another', async () => {
    const loadDownloadUrl = answeringLoader();
    const openUrl = jest.fn();
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);

    await act(async () => {
      result.current.open(ATTACHMENT_ID);
      result.current.open(OTHER_ID);
    });

    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(2));
    expect(result.current.downloads[ATTACHMENT_ID]).toEqual({ status: 'opened' });
    expect(result.current.downloads[OTHER_ID]).toEqual({ status: 'opened' });
    expect(openUrl).toHaveBeenCalledWith(SIGNED_URL);
  });
});

describe('authenticated attachment visit and signed hand-off proof', () => {
  it('retires callbacks and a held signed URL after a message/opening ABA', async () => {
    const waiting = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockReturnValueOnce(waiting.promise)
      .mockResolvedValue(buildDownloadUrl(ATTACHMENT_ID));
    const openUrl = jest.fn();
    let scope = buildAttachmentScope([ATTACHMENT_ID]);
    const { result, rerender } = await renderHook(() =>
      useAttachmentDownload({
        loadDownloadUrl,
        openUrl,
        scope,
        policy: ATTACHMENT_TEST_POLICY,
        now: attachmentTestNow,
      })
    );
    const oldOpen = result.current.open;
    await act(async () => oldOpen(ATTACHMENT_ID));
    const initial = scope;
    scope = { ...scope, openingId: 'other-opening', messageId: OTHER_ID };
    await rerender(undefined);
    scope = initial;
    await rerender(undefined);
    await act(async () => oldOpen(ATTACHMENT_ID));
    await act(async () => waiting.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: STALE_URL })));
    expect(loadDownloadUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).not.toHaveBeenCalled();
    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
    expect(openUrl).not.toHaveBeenCalledWith(STALE_URL);
  });

  it('retires an old signed URL and callback across member A to B to A with the same session', async () => {
    const waiting = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockReturnValueOnce(waiting.promise)
      .mockResolvedValue(buildDownloadUrl(ATTACHMENT_ID));
    const openUrl = jest.fn();
    let scope = buildAttachmentScope([ATTACHMENT_ID]);
    const { result, rerender } = await renderHook(() =>
      useAttachmentDownload({
        loadDownloadUrl,
        openUrl,
        scope,
        policy: ATTACHMENT_TEST_POLICY,
        now: attachmentTestNow,
      })
    );
    const oldOpen = result.current.open;
    const first = scope;
    await act(async () => oldOpen(ATTACHMENT_ID));
    scope = { ...scope, memberId: uuid(799) };
    await rerender(undefined);
    scope = first;
    await rerender(undefined);
    await act(async () => oldOpen(ATTACHMENT_ID));
    await act(async () => waiting.resolve(buildDownloadUrl(ATTACHMENT_ID, { url: STALE_URL })));
    expect(loadDownloadUrl).toHaveBeenCalledTimes(1);
    expect(openUrl).not.toHaveBeenCalled();
    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
  });

  it('a same-auth late refusal during readiness loss blocks recovery while another identity is unaffected', async () => {
    const waiting = deferred<InboxAttachmentDownloadUrl>();
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockReturnValueOnce(waiting.promise)
      .mockResolvedValue(buildDownloadUrl(ATTACHMENT_ID));
    const openUrl = jest.fn();
    let scope = buildAttachmentScope([ATTACHMENT_ID]);
    const { result, rerender } = await renderHook(() =>
      useAttachmentDownload({
        loadDownloadUrl,
        openUrl,
        scope,
        policy: ATTACHMENT_TEST_POLICY,
        now: attachmentTestNow,
      })
    );
    await act(async () => result.current.open(ATTACHMENT_ID));
    scope = { ...scope, ready: false };
    await rerender(undefined);
    await act(async () => waiting.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    scope = { ...scope, ready: true };
    await rerender(undefined);
    expect(result.current.isDenied).toBe(true);
    expect(result.current.canRead).toBe(false);
    await act(async () => result.current.open(ATTACHMENT_ID));
    expect(loadDownloadUrl).toHaveBeenCalledTimes(1);
    scope = { ...scope, sessionId: 'new-session' };
    await rerender(undefined);
    expect(result.current.isDenied).toBe(false);
    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
  });

  it.each(['client', 'member'] as const)(
    'ignores a delayed refusal from a replaced %s',
    async (replacement) => {
      const waiting = deferred<InboxAttachmentDownloadUrl>();
      const loadDownloadUrl = jest
        .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
        .mockReturnValueOnce(waiting.promise)
        .mockResolvedValue(buildDownloadUrl(ATTACHMENT_ID));
      const openUrl = jest.fn();
      let scope = buildAttachmentScope([ATTACHMENT_ID]);
      const { result, rerender } = await renderHook(() =>
        useAttachmentDownload({
          loadDownloadUrl,
          openUrl,
          scope,
          policy: ATTACHMENT_TEST_POLICY,
          now: attachmentTestNow,
        })
      );
      await act(async () => result.current.open(ATTACHMENT_ID));
      scope =
        replacement === 'client' ? { ...scope, client: {} } : { ...scope, memberId: uuid(799) };
      await rerender(undefined);
      await act(async () => waiting.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
      expect(result.current.isDenied).toBe(false);
      await act(async () => result.current.open(ATTACHMENT_ID));
      await waitFor(() => expect(openUrl).toHaveBeenCalledTimes(1));
    }
  );

  it.each([
    { workspaceId: OTHER_ID },
    { url: 'http://files.example.test/wrong' },
    { url: 'https://user:password@files.example.test/wrong' },
    { url: 'https://other.example.test/wrong' },
    { expiresAt: '2031-05-05T10:00:00.000Z' },
    { expiresAt: '2031-05-05T10:01:30.001Z' },
  ])('rejects invalid signed hand-off scope, origin or expiry %p', async (change) => {
    const openUrl = jest.fn();
    const loadDownloadUrl = jest
      .fn<Promise<InboxAttachmentDownloadUrl>, LoadCall>()
      .mockResolvedValue(buildDownloadUrl(ATTACHMENT_ID, change));
    const { result } = await renderDownloads(loadDownloadUrl, openUrl);
    await act(async () => result.current.open(ATTACHMENT_ID));
    await waitFor(() =>
      expect(result.current.downloads[ATTACHMENT_ID]).toEqual({
        status: 'failed',
        failure: 'mismatch',
      })
    );
    expect(openUrl).not.toHaveBeenCalled();
  });

  it('never dispatches an attachment outside the current copied IDs or with incoherent session proof', async () => {
    const loadDownloadUrl = answeringLoader();
    let scope = buildAttachmentScope([ATTACHMENT_ID], { sessionUserId: 'different-user' });
    const { result, rerender } = await renderHook(() =>
      useAttachmentDownload({
        loadDownloadUrl,
        openUrl: jest.fn(),
        scope,
        policy: ATTACHMENT_TEST_POLICY,
        now: attachmentTestNow,
      })
    );
    await act(async () => result.current.open(ATTACHMENT_ID));
    scope = { ...scope, sessionUserId: scope.userId };
    await rerender(undefined);
    await act(async () => result.current.open(OTHER_ID));
    expect(loadDownloadUrl).not.toHaveBeenCalled();
  });
});
