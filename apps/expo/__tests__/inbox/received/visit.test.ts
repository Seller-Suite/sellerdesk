import { ApiError } from '@repo/api-client';

import {
  createIdentityRegistry,
  createInboxVisit,
  createRefusalLatch,
  InboxVisitClosedError,
  isRefusalError,
  isThreadNotFoundError,
  runInVisit,
} from '@/inbox/received/visit';
import { canAutoMarkRead, type AutoMarkReadState } from '@/inbox/received/utils';

describe('error classification', () => {
  it.each([
    [new ApiError(401, 'unauthorized', 'x'), true, false],
    [new ApiError(403, 'forbidden', 'x'), true, false],
    [new ApiError(404, 'workspace_not_found', 'x'), true, false],
    [new ApiError(404, 'unknown_error', 'body stripped'), true, false],
    [new ApiError(404, 'conversation_not_found', 'x'), false, true],
    [new ApiError(404, 'not_found', 'x'), false, true],
    [new ApiError(500, 'internal_error', 'x'), false, false],
    [new ApiError(429, 'rate_limited', 'x'), false, false],
    [new TypeError('Network request failed'), false, false],
    [new DOMException('aborted', 'AbortError'), false, false],
    [new InboxVisitClosedError(), false, false],
    ['401', false, false],
  ])('classifies %p', (error, refusal, threadGone) => {
    expect(isRefusalError(error)).toBe(refusal);
    expect(isThreadNotFoundError(error)).toBe(threadGone);
  });
});

describe('inbox visit', () => {
  it('gives every visit its own id and latches a refusal for good', () => {
    const first = createInboxVisit();
    const second = createInboxVisit();
    expect(first.id).not.toBe(second.id);
    const listener = jest.fn();
    const unsubscribe = first.subscribe(listener);
    first.latchDenied();
    first.latchDenied();
    expect(first.isDenied()).toBe(true);
    expect(second.isDenied()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('starts inactive, opens only once registered, and a refusal or a retirement closes it', () => {
    const visit = createInboxVisit();
    expect(visit.isRetired()).toBe(true);
    expect(visit.isOpen()).toBe(false);
    visit.activate();
    expect(visit.isRetired()).toBe(false);
    expect(visit.isOpen()).toBe(true);
    visit.latchDenied();
    expect(visit.isOpen()).toBe(false);
    const other = createInboxVisit();
    other.activate();
    other.retire();
    expect(other.isOpen()).toBe(false);
  });

  it('retires and can be activated again for a repeated effect', () => {
    const visit = createInboxVisit();
    visit.activate();
    visit.retire();
    expect(visit.isRetired()).toBe(true);
    visit.activate();
    expect(visit.isRetired()).toBe(false);
  });

  it('refuses to run any work before the visit is registered', async () => {
    const work = jest.fn().mockResolvedValue('data');
    await expect(runInVisit(createInboxVisit(), work)).rejects.toBeInstanceOf(
      InboxVisitClosedError
    );
    expect(work).not.toHaveBeenCalled();
  });

  it('latches on a real 401 or 403 even when the caller no longer wants the answer', async () => {
    for (const status of [401, 403]) {
      const visit = createInboxVisit();
      visit.activate();
      await expect(
        runInVisit(visit, async () => {
          throw new ApiError(status, 'x', 'x');
        })
      ).rejects.toBeInstanceOf(ApiError);
      expect(visit.isDenied()).toBe(true);
    }
  });

  it('does not latch on outages, server errors, aborts or a missing thread', async () => {
    const visit = createInboxVisit();
    visit.activate();
    for (const error of [
      new TypeError('Network request failed'),
      new ApiError(500, 'internal_error', 'x'),
      new ApiError(404, 'conversation_not_found', 'x'),
      new DOMException('aborted', 'AbortError'),
    ]) {
      await expect(runInVisit(visit, () => Promise.reject(error))).rejects.toBe(error);
    }
    expect(visit.isDenied()).toBe(false);
  });

  it('refuses to start work on a denied or retired visit and discards a late result', async () => {
    const work = jest.fn().mockResolvedValue('data');
    const denied = createInboxVisit();
    denied.activate();
    denied.latchDenied();
    await expect(runInVisit(denied, work)).rejects.toBeInstanceOf(InboxVisitClosedError);
    const retired = createInboxVisit();
    retired.activate();
    retired.retire();
    await expect(runInVisit(retired, work)).rejects.toBeInstanceOf(InboxVisitClosedError);
    expect(work).not.toHaveBeenCalled();

    const visit = createInboxVisit();
    visit.activate();
    let release = () => {};
    const late = runInVisit(
      visit,
      () => new Promise<string>((resolve) => (release = () => resolve('secret')))
    );
    visit.latchDenied();
    release();
    await expect(late).rejects.toBeInstanceOf(InboxVisitClosedError);
    const retiredLate = createInboxVisit();
    retiredLate.activate();
    const second = runInVisit(
      retiredLate,
      () => new Promise<string>((resolve) => (release = () => resolve('secret')))
    );
    retiredLate.retire();
    release();
    await expect(second).rejects.toBeInstanceOf(InboxVisitClosedError);
  });
});

describe('canAutoMarkRead', () => {
  const ready: AutoMarkReadState = {
    canMarkRead: true,
    visitOpen: true,
    threadActive: true,
    appActive: true,
    detailFresh: true,
    timelineFresh: true,
    needsRead: true,
    newestMessageId: 'm2',
    markedThroughMessageId: 'm1',
  };
  it('allows a fresh, active, authorised thread with a new newest message', () => {
    expect(canAutoMarkRead(ready)).toBe(true);
    expect(canAutoMarkRead({ ...ready, markedThroughMessageId: undefined })).toBe(true);
  });
  it.each([
    ['not authorised', { canMarkRead: false }],
    ['visit closed', { visitOpen: false }],
    ['thread not active', { threadActive: false }],
    ['app in background', { appActive: false }],
    ['detail not fresh', { detailFresh: false }],
    ['timeline not fresh', { timelineFresh: false }],
    ['nothing unread', { needsRead: false }],
    ['no message', { newestMessageId: undefined }],
    ['already marked', { markedThroughMessageId: 'm2' }],
  ])('refuses when %s', (_name, change) => {
    expect(canAutoMarkRead({ ...ready, ...change })).toBe(false);
  });
});

describe('refusal latch and identity registry', () => {
  const identity = {
    client: {},
    queryClient: {},
    sessionId: 'session-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
    canRead: true,
    canReply: true,
  };

  it('is shared by every mount of an identity, so a refusal on an older mount closes the newer one', () => {
    const latch = createRefusalLatch();
    const older = createInboxVisit(latch);
    const newer = createInboxVisit(latch);
    older.activate();
    newer.activate();
    older.retire();
    older.latchDenied();
    expect(newer.isDenied()).toBe(true);
    expect(newer.isOpen()).toBe(false);
    const other = createInboxVisit(createRefusalLatch());
    other.activate();
    expect(other.isOpen()).toBe(true);
  });

  it('notifies a mount when its identity is refused or when it is registered or retired', () => {
    const latch = createRefusalLatch();
    const visit = createInboxVisit(latch);
    const listener = jest.fn();
    const unsubscribe = visit.subscribe(listener);
    visit.activate();
    latch.latchDenied();
    visit.retire();
    expect(listener).toHaveBeenCalledTimes(3);
    unsubscribe();
    createInboxVisit(latch).latchDenied();
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('gives the same identity the same latch and any change of identity a different one', () => {
    const registry = createIdentityRegistry();
    const latch = registry.latchFor(identity);
    expect(registry.latchFor({ ...identity })).toBe(latch);
    for (const change of [
      { client: {} },
      { queryClient: {} },
      { sessionId: 'session-2' },
      { userId: 'user-2' },
      { workspaceId: 'workspace-2' },
      { workspaceId: undefined },
      { canRead: false },
      { canReply: false },
    ])
      expect(registry.latchFor({ ...identity, ...change })).not.toBe(latch);
  });

  it('returns a refused identity its refused latch after other identities came and went', () => {
    const registry = createIdentityRegistry();
    const refused = registry.latchFor(identity);
    refused.latchDenied();
    registry.latchFor({ ...identity, userId: undefined, sessionId: undefined });
    registry.latchFor({ ...identity, userId: 'user-2', sessionId: 'session-2' });
    expect(registry.latchFor({ ...identity })).toBe(refused);
    expect(registry.latchFor({ ...identity }).isDenied()).toBe(true);
  });

  it('forgets unrefused identities before a refused one when its memory is full', () => {
    const registry = createIdentityRegistry();
    const refused = registry.latchFor(identity);
    refused.latchDenied();
    for (let index = 0; index < 40; index += 1)
      registry.latchFor({ ...identity, sessionId: `other-${index}` });
    expect(registry.latchFor({ ...identity })).toBe(refused);
  });
});
