import { ApiError, createApiClient, createInboxAssignmentClient } from '@repo/api-client';
import type { AssignConversationResult, Permission } from '@repo/contracts';
import { QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, configure, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { createInboxAssignmentApi } from '@/inbox/assignment/createInboxAssignmentApi';
import { AssignmentResponseMismatch } from '@/inbox/assignment/errors';
import type { InboxAssignmentApi } from '@/inbox/assignment/types';
import { useAssignmentVisit } from '@/inbox/assignment/useAssignmentVisit';
import { useConversationAssignment } from '@/inbox/assignment/useConversationAssignment';

import {
  ASHA,
  CONVERSATION,
  ME,
  MEMBERS,
  RAVI,
  WORKSPACE,
  assignment,
  changeResult,
  createApi,
} from '../../utils/assignmentSheetHarness';
import { createTestQueryClient } from '../../utils/shellTestProviders';

jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => jest.requireActual('../../utils/assignmentSheetHarness').mockUseSession(),
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () =>
    jest.requireActual('../../utils/assignmentSheetHarness').mockUseWorkspaceContext(),
}));

configure({ asyncUtilTimeout: 5000 });

type HookProps = { isOpen: boolean; ready: boolean; permissions: readonly Permission[] };
const FULL: readonly Permission[] = ['inbox.read', 'inbox.reply'];
const OPEN: HookProps = { isOpen: true, ready: true, permissions: FULL };

// Renders the hook alone so handlers from earlier renders can be kept and called later, as a retained closure would be.
async function setup(api: InboxAssignmentApi, { waitForRows = true } = {}) {
  const queryClient = createTestQueryClient();
  const onClose = jest.fn();
  const onChanged = jest.fn();
  const renders: {
    ready: boolean;
    isOpen: boolean;
    rows: number;
    isLoading: boolean;
    isActive: boolean;
  }[] = [];
  const visitHolder: { current: ReturnType<typeof useAssignmentVisit> | null } = { current: null };
  function wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  const view = await renderHook(
    (props: HookProps) => {
      const visit = useAssignmentVisit();
      visitHolder.current = visit;
      const value = useConversationAssignment({
        api,
        workspaceId: WORKSPACE,
        conversationId: CONVERSATION,
        currentMemberId: ME,
        scopeKey: 'scope-1',
        permissions: props.permissions,
        ready: props.ready,
        isOpen: props.isOpen,
        visit,
        onChanged,
        onClose,
      });
      renders.push({
        ready: props.ready,
        isOpen: props.isOpen,
        rows: value.rows.length,
        isLoading: value.isLoading,
        isActive: value.isActive,
      });
      return value;
    },
    { wrapper, initialProps: OPEN }
  );
  const rowFor = (title: string) => view.result.current.rows.find((row) => row.title === title)!;
  const loaded = () => waitFor(() => expect(view.result.current.rows.length).toBeGreaterThan(0));
  if (waitForRows) await loaded();
  return { ...view, queryClient, onClose, onChanged, rowFor, loaded, visitHolder, renders };
}

// A promise the test settles by hand, to hold a request in flight.
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((onResolve) => {
    resolve = onResolve;
  });
  return { promise, resolve };
}

afterEach(() => onlineManager.setOnline(true));

describe('useConversationAssignment retained handlers', () => {
  it.each([
    ['closed and reopened', [{ isOpen: false }, { isOpen: true }]],
    ['made unready and ready again', [{ ready: false }, { ready: true }]],
    [
      'closed, made unready, readied and reopened',
      [{ isOpen: false }, { ready: false }, { ready: true }, { isOpen: true }],
    ],
  ])(
    'sends nothing from a press retained across a sheet that was %s, and the fresh press works',
    async (_label, steps) => {
      const api = createApi();
      const { result, rerender, rowFor, loaded, onClose } = await setup(api);
      const retainedAssign = result.current.assign;
      const retainedRow = rowFor('Asha');
      let props = OPEN;
      for (const step of steps) {
        props = { ...props, ...step };
        await rerender(props);
      }
      await loaded();
      await act(async () => retainedAssign(retainedRow));
      expect(api.changeAssignment).not.toHaveBeenCalled();
      expect(result.current.isSaving).toBe(false);
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => result.current.assign(rowFor('Asha')));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(api.changeAssignment).toHaveBeenCalledTimes(1);
      expect(api.changeAssignment).toHaveBeenCalledWith(expect.anything(), {
        assigneeMemberId: ASHA,
        expectedAssignmentRevision: 3,
      });
    }
  );

  it.each([
    ['closed and reopened', [{ isOpen: false }, { isOpen: true }]],
    ['made unready and ready again', [{ ready: false }, { ready: true }]],
  ])(
    'refuses a retry retained across a sheet that was %s without any extra read, and a fresh retry works',
    async (_label, steps) => {
      const getAssignment = jest
        .fn()
        .mockRejectedValueOnce(new ApiError(500, 'internal_error', 'x'))
        .mockResolvedValue(assignment(null));
      const api = createApi({ getAssignment });
      const { result, rerender, loaded } = await setup(api, { waitForRows: false });
      await waitFor(() => expect(result.current.hasLoadError).toBe(true));
      const retainedRetry = result.current.retryLoad;
      let props = OPEN;
      for (const step of steps) {
        props = { ...props, ...step };
        await rerender(props);
      }
      await loaded();
      expect(getAssignment).toHaveBeenCalledTimes(2);
      expect(api.listAssignableMembers).toHaveBeenCalledTimes(2);
      await act(async () => retainedRetry());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(getAssignment).toHaveBeenCalledTimes(2);
      expect(api.listAssignableMembers).toHaveBeenCalledTimes(2);

      await act(async () => result.current.retryLoad());
      await waitFor(() => expect(getAssignment).toHaveBeenCalledTimes(3));
    }
  );

  it('closes the sheet only from the control of the current opening', async () => {
    const api = createApi();
    const { result, rerender, onClose, loaded } = await setup(api);
    const retainedClose = result.current.requestClose;
    await rerender({ ...OPEN, isOpen: false });
    await rerender(OPEN);
    await loaded();
    await act(async () => retainedClose());
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => result.current.requestClose());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('sends one request for two presses in the same tick', async () => {
    const pending = deferred<AssignConversationResult>();
    const changeAssignment = jest.fn(() => pending.promise);
    const api = createApi({ changeAssignment });
    const { result, rowFor, onClose } = await setup(api);
    const asha = rowFor('Asha');
    const ravi = rowFor('Ravi');
    await act(async () => {
      result.current.assign(asha);
      result.current.assign(asha);
      result.current.assign(ravi);
    });
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    expect(result.current.isSaving).toBe(true);
    // A fresh handler from a later render is refused while the first save is still in flight.
    await act(async () => result.current.assign(ravi));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(result.current.isSaving).toBe(false);
  });

  it('does not send a press that was accepted but became stale before the request left, and shows no error for it', async () => {
    const api = createApi();
    const { result, rowFor, onClose, onChanged, visitHolder } = await setup(api);
    const asha = rowFor('Asha');
    // The press is accepted; a refusal then latches the visit before the mutation reaches the network (the latch is synchronous).
    await act(async () => {
      result.current.assign(asha);
      visitHolder.current!.refuse();
    });
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(api.changeAssignment).not.toHaveBeenCalled();
    expect(result.current.saveError).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('does not send once the role can no longer change assignments, or the screen shows another revision', async () => {
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null, 3))
      .mockResolvedValue(assignment(ASHA, 5));
    const api = createApi({ getAssignment });
    const { result, rerender, rowFor, loaded } = await setup(api);
    const oldAssign = result.current.assign;
    const oldRavi = rowFor('Ravi');
    await rerender({ ...OPEN, permissions: ['inbox.read'] });
    await act(async () => oldAssign(oldRavi));
    expect(api.changeAssignment).not.toHaveBeenCalled();
    expect(result.current.canChange).toBe(false);

    await rerender({ ...OPEN, isOpen: false });
    await rerender(OPEN);
    await loaded();
    // The reopened sheet shows revision 5 with Asha as handler; the press from revision 3 cannot be used.
    await waitFor(() => expect(rowFor('Asha').selected).toBe(true));
    await act(async () => oldAssign(oldRavi));
    expect(api.changeAssignment).not.toHaveBeenCalled();
    await act(async () => result.current.assign(rowFor('Ravi')));
    await waitFor(() => expect(api.changeAssignment).toHaveBeenCalledTimes(1));
    expect(api.changeAssignment).toHaveBeenCalledWith(expect.anything(), {
      assigneeMemberId: RAVI,
      expectedAssignmentRevision: 5,
    });
  });

  it('refuses to send the row that is already the handler, and rows that were never shown', async () => {
    const api = createApi({ getAssignment: jest.fn(async () => assignment(ASHA, 3)) });
    const { result, rowFor } = await setup(api);
    await act(async () => result.current.assign(rowFor('Asha')));
    await act(async () =>
      result.current.assign({
        key: 'stranger',
        memberId: '99999999-9999-4999-8999-999999999999',
        title: 'Stranger',
        subtitle: '',
        selected: false,
        isUnavailable: false,
      })
    );
    expect(api.changeAssignment).not.toHaveBeenCalled();
  });
});

describe('useConversationAssignment network behaviour', () => {
  it('sends once while offline instead of pausing, and never replays after reconnecting', async () => {
    const changeAssignment = jest.fn().mockRejectedValue(new TypeError('Network request failed'));
    const api = createApi({ changeAssignment });
    const { result, rowFor, onClose } = await setup(api);
    onlineManager.setOnline(false);
    await act(async () => result.current.assign(rowFor('Asha')));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    expect(result.current.saveError).toBeInstanceOf(TypeError);
    await act(async () => onlineManager.setOnline(true));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('starts reads at once while offline instead of pausing them', async () => {
    onlineManager.setOnline(false);
    const api = createApi();
    const { result } = await setup(api);
    expect(api.getAssignment).toHaveBeenCalledTimes(1);
    expect(result.current.rows.length).toBeGreaterThan(0);
  });

  it.each([
    ['another handler than the one chosen', changeResult(RAVI, 4)],
    ['a revision that skipped ahead', changeResult(ASHA, 9)],
    ['a change that did not move the revision', changeResult(ASHA, 3)],
    ['another conversation', { ...changeResult(ASHA, 4), conversationId: RAVI }],
  ])('records nothing and refreshes when the server answers %s', async (_label, answer) => {
    const changeAssignment = jest.fn().mockResolvedValue(answer);
    const api = createApi({ changeAssignment });
    const { result, rowFor, onClose, onChanged, queryClient } = await setup(api);
    await act(async () => result.current.assign(rowFor('Asha')));
    await waitFor(() => expect(result.current.saveError).not.toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    const [cached] = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached![1]).toEqual(assignment(null, 3));
    // The sheet re-reads the truth instead of trusting the answer.
    await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(2));
  });

  it('accepts a no-op answer that reports a newer stored revision and records it', async () => {
    const changeAssignment = jest
      .fn()
      .mockResolvedValue({ ...changeResult(ASHA, 7), changed: false });
    const api = createApi({ changeAssignment });
    const { result, rowFor, onClose, onChanged, queryClient } = await setup(api);
    await act(async () => result.current.assign(rowFor('Asha')));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
    const [cached] = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached![1]).toEqual(assignment(ASHA, 7));
  });
});

describe('useConversationAssignment with the real clients', () => {
  // Serves the three assignment endpoints from one fetch stub and counts what was asked of each.
  function buildRealApi(changeBody: unknown) {
    const calls = { assignmentReads: 0, changes: 0, members: 0 };
    const fetchStub = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith('/members')) {
        calls.members += 1;
        return Response.json({ members: MEMBERS });
      }
      if (pathname.endsWith('/assignee') && init?.method === 'PUT') {
        calls.changes += 1;
        return Response.json(changeBody);
      }
      calls.assignmentReads += 1;
      return Response.json(assignment(null, 3));
    });
    const options = { fetch: fetchStub as unknown as typeof fetch };
    const api = createInboxAssignmentApi(
      createApiClient('http://api.test', options),
      createInboxAssignmentClient('http://api.test', options)
    );
    return { api, calls };
  }

  it('turns the client mismatch error into the sheet own, records nothing and re-reads', async () => {
    const { api, calls } = buildRealApi(changeResult(RAVI, 4));
    await expect(
      api.changeAssignment(
        { workspaceId: WORKSPACE, conversationId: CONVERSATION },
        { assigneeMemberId: ASHA, expectedAssignmentRevision: 3 }
      )
    ).rejects.toBeInstanceOf(AssignmentResponseMismatch);
    calls.changes = 0;

    const { result, rowFor, onClose, onChanged } = await setup(api);
    await act(async () => result.current.assign(rowFor('Asha')));
    await waitFor(() =>
      expect(result.current.saveError).toBeInstanceOf(AssignmentResponseMismatch)
    );
    expect(calls.changes).toBe(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    // The answer is not trusted; the assignment is read again.
    await waitFor(() => expect(calls.assignmentReads).toBeGreaterThanOrEqual(2));
  });
});

describe('useConversationAssignment late completions', () => {
  it('sends nothing more when a pending offline save outlives a close, reopen and reconnect, and the fresh press works after it settles', async () => {
    const pending = deferred<AssignConversationResult>();
    const changeAssignment = jest
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(changeResult(RAVI, 5));
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null, 3))
      .mockResolvedValueOnce(assignment(null, 3))
      .mockResolvedValue(assignment(ASHA, 4));
    const api = createApi({ changeAssignment, getAssignment });
    const { result, rerender, rowFor, loaded, onClose, onChanged, queryClient } = await setup(api);

    onlineManager.setOnline(false);
    const retainedAssign = result.current.assign;
    const retainedAsha = rowFor('Asha');
    await act(async () => result.current.assign(retainedAsha));
    expect(changeAssignment).toHaveBeenCalledTimes(1);

    await rerender({ ...OPEN, isOpen: false });
    await rerender(OPEN);
    await loaded();
    await act(async () => onlineManager.setOnline(true));
    // The reopened sheet still waits for the one save in flight; neither the retained nor a fresh press can add another.
    await act(async () => retainedAssign(retainedAsha));
    await act(async () => result.current.assign(rowFor('Ravi')));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    expect(result.current.isSaving).toBe(true);

    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    // It never closes the reopened sheet, tells the owner or writes into it; the truth is read again.
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    await waitFor(() => expect(rowFor('Asha').selected).toBe(true));
    const [cached] = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached![1]).toEqual(assignment(ASHA, 4));
    expect(changeAssignment).toHaveBeenCalledTimes(1);

    // The fresh handler now works, against the revision the re-read showed.
    await act(async () => result.current.assign(rowFor('Ravi')));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(changeAssignment).toHaveBeenCalledTimes(2);
    expect(changeAssignment).toHaveBeenLastCalledWith(expect.anything(), {
      assigneeMemberId: RAVI,
      expectedAssignmentRevision: 4,
    });
  });
});

describe('useConversationAssignment coherence', () => {
  it('never renders a roster, a handler or a finished load while not open, ready and active', async () => {
    const api = createApi();
    const { rerender, loaded, renders } = await setup(api);
    await rerender({ ...OPEN, ready: false });
    await rerender({ ...OPEN, ready: true });
    await loaded();
    await rerender({ ...OPEN, isOpen: false });
    await rerender(OPEN);
    await loaded();
    const notActive = renders.filter((render) => !render.ready || !render.isOpen);
    expect(notActive.length).toBeGreaterThan(0);
    for (const render of notActive) {
      expect(render.rows).toBe(0);
      expect(render.isActive).toBe(false);
      expect(render.isLoading).toBe(true);
    }
  });

  // Starts a save that stays in flight and returns what the tests need to break and then settle it.
  async function startSlowSave(extra: Partial<Parameters<typeof createApi>[0]> = {}) {
    const pending = deferred<AssignConversationResult>();
    const changeAssignment = jest
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(changeResult(RAVI, 5));
    const api = createApi({ changeAssignment, ...extra });
    const view = await setup(api);
    await act(async () => view.result.current.assign(view.rowFor('Asha')));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    return { ...view, api, pending, changeAssignment };
  }

  it('gives a save that finishes while the session is not verified no callback, no cache and no read, then rereads when ready', async () => {
    const {
      result,
      rerender,
      pending,
      api,
      onClose,
      onChanged,
      queryClient,
      loaded,
      rowFor,
      changeAssignment,
    } = await startSlowSave();
    await rerender({ ...OPEN, ready: false });
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(
      queryClient
        .getQueriesData({ queryKey: ['inboxAssignment'] })
        .filter(([, data]) => data !== undefined)
    ).toHaveLength(0);
    expect(api.getAssignment).toHaveBeenCalledTimes(1);

    await rerender(OPEN);
    await loaded();
    expect(api.getAssignment).toHaveBeenCalledTimes(2);
    changeAssignment.mockResolvedValue(changeResult(RAVI, 4));
    await act(async () => result.current.assign(rowFor('Ravi')));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(changeAssignment).toHaveBeenCalledTimes(2);
  });

  it('gives a save that finishes during a refetch no callback and no cache until the read settles', async () => {
    const reread = deferred<ReturnType<typeof assignment>>();
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null, 3))
      .mockReturnValueOnce(reread.promise);
    const { result, pending, onClose, onChanged, queryClient } = await startSlowSave({
      getAssignment,
    });
    await act(async () => result.current.retryLoad());
    await waitFor(() => expect(result.current.isRefreshing).toBe(true));
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    const [cached] = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached![1]).toEqual(assignment(null, 3));
    await act(async () => reread.resolve(assignment(ASHA, 4)));
    await waitFor(() =>
      expect(result.current.rows.find((row) => row.title === 'Asha')?.selected).toBe(true)
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it('gives a save that finishes while a read is in error no callback, no cache and no roster', async () => {
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null, 3))
      .mockRejectedValueOnce(new ApiError(500, 'internal_error', 'x'));
    const { result, pending, onClose, onChanged } = await startSlowSave({ getAssignment });
    await act(async () => result.current.retryLoad());
    await waitFor(() => expect(result.current.hasLoadError).toBe(true));
    expect(result.current.rows).toHaveLength(0);
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(result.current.rows).toHaveLength(0);
  });

  it('gives a save that finishes after the sheet closed, while still verified, no callback and no data', async () => {
    const { result, rerender, pending, api, onClose, onChanged, queryClient } =
      await startSlowSave();
    await rerender({ ...OPEN, isOpen: false });
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(result.current.isSaving).toBe(false));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(
      queryClient
        .getQueriesData({ queryKey: ['inboxAssignment'] })
        .filter(([, data]) => data !== undefined)
    ).toHaveLength(0);
    expect(api.getAssignment).toHaveBeenCalledTimes(1);
  });

  it('still reports and closes for a coherent save of the current opening', async () => {
    const { result, pending, onClose, onChanged, queryClient } = await startSlowSave();
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
    const [cached] = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached![1]).toEqual(assignment(ASHA, 4));
    expect(result.current.isSaving).toBe(false);
  });
});
