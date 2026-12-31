import { ApiError } from '@repo/api-client';
import type { AssignConversationResult } from '@repo/contracts';
import { act, configure, fireEvent, screen, waitFor } from '@testing-library/react-native';

import {
  ASHA,
  CONVERSATION,
  MEMBERS,
  OTHER_CONVERSATION,
  OTHER_WORKSPACE,
  RAVI,
  WORKSPACE,
  assignment,
  changeResult,
  createApi,
  mockAssignmentEnv,
  renderSheet,
  resetAssignmentEnv,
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

// Rendering a native modal is slow on a busy machine, so async queries wait longer than the 1 s default.
configure({ asyncUtilTimeout: 5000 });

const ACCESS_LOST = 'You no longer have access to this conversation’s assignment.';
const LOAD_FAILED = 'We could not load the team. Check your connection and try again.';
const row = (name: RegExp | string) => screen.findByRole('button', { name });

// A promise the test settles by hand, to hold a request in flight.
function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

beforeEach(resetAssignmentEnv);

describe('AssignmentSheet access scope', () => {
  it('requests nothing until the session and workspace selection are ready, then loads', async () => {
    mockAssignmentEnv.isPending = true;
    const api = createApi();
    const { update } = await renderSheet(api);
    expect(api.getAssignment).not.toHaveBeenCalled();
    expect(api.listAssignableMembers).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
    mockAssignmentEnv.isPending = false;
    mockAssignmentEnv.isSelectionReady = false;
    await update();
    expect(api.getAssignment).not.toHaveBeenCalled();
    mockAssignmentEnv.isSelectionReady = true;
    await update();
    expect(await row(/^Asha/)).toBeOnTheScreen();
    expect(api.getAssignment).toHaveBeenCalledTimes(1);
  });

  it('requests nothing while the session is refreshing or names another user, and loads once it is coherent', async () => {
    mockAssignmentEnv.isRefetching = true;
    const api = createApi();
    const { update } = await renderSheet(api);
    expect(api.getAssignment).not.toHaveBeenCalled();
    mockAssignmentEnv.isRefetching = false;
    mockAssignmentEnv.sessionUserId = 'someone-else';
    await update();
    expect(api.getAssignment).not.toHaveBeenCalled();
    expect(api.listAssignableMembers).not.toHaveBeenCalled();
    mockAssignmentEnv.sessionUserId = undefined;
    await update();
    expect(await row(/^Asha/)).toBeOnTheScreen();
    expect(api.getAssignment).toHaveBeenCalledTimes(1);
  });

  it('renders nothing and requests nothing without a signed-in user, a session or a selected workspace', async () => {
    const api = createApi();
    mockAssignmentEnv.user = null;
    const { update, toJSON } = await renderSheet(api);
    expect(toJSON()).toBeNull();
    mockAssignmentEnv.user = { id: 'user-1' };
    mockAssignmentEnv.session = null;
    await update();
    expect(toJSON()).toBeNull();
    mockAssignmentEnv.session = { id: 'session-1' };
    mockAssignmentEnv.workspace = undefined;
    await update();
    expect(toJSON()).toBeNull();
    expect(api.getAssignment).not.toHaveBeenCalled();
  });

  it('keys every query by scope, instance, workspace and conversation, and leaves nothing cached once closed', async () => {
    const api = createApi();
    const { update, cachedAssignmentQueries, cachedMemberQueries } = await renderSheet(api);
    await row(/^Asha/);
    const [assignmentQuery] = cachedAssignmentQueries();
    expect(cachedAssignmentQueries()).toHaveLength(1);
    expect(cachedMemberQueries()).toHaveLength(1);
    expect(assignmentQuery!.queryKey).toEqual([
      'inboxAssignment',
      expect.stringContaining('session-1'),
      expect.any(String),
      WORKSPACE,
      CONVERSATION,
    ]);
    expect(assignmentQuery!.options.gcTime).toBe(0);
    expect(assignmentQuery!.options.retry).toBe(false);
    await update({ isOpen: false });
    expect(cachedAssignmentQueries()).toHaveLength(0);
    expect(cachedMemberQueries()).toHaveLength(0);
    // Reopening is a new visit: it reads again and never serves the earlier answer.
    await update({ isOpen: true });
    expect(await row(/^Asha/)).toBeOnTheScreen();
    expect(api.getAssignment).toHaveBeenCalledTimes(2);
    expect(api.listAssignableMembers).toHaveBeenCalledTimes(2);
  });

  it('leaves no cache behind when the sheet unmounts', async () => {
    const { unmount, cachedAssignmentQueries, cachedMemberQueries } =
      await renderSheet(createApi());
    await row(/^Asha/);
    await unmount();
    expect(cachedAssignmentQueries()).toHaveLength(0);
    expect(cachedMemberQueries()).toHaveLength(0);
  });

  it.each([
    ['a different session', () => (mockAssignmentEnv.session = { id: 'session-2' })],
    ['a different user', () => (mockAssignmentEnv.user = { id: 'user-2' })],
    [
      'a different workspace',
      () =>
        (mockAssignmentEnv.workspace = {
          id: OTHER_WORKSPACE,
          permissions: ['inbox.read', 'inbox.reply'],
        }),
    ],
    [
      'different permissions',
      () => (mockAssignmentEnv.workspace = { id: WORKSPACE, permissions: ['inbox.read'] }),
    ],
  ])('restarts with nothing carried over when the access scope is %s', async (_label, change) => {
    const second = deferred<ReturnType<typeof assignment>>();
    const api = createApi({
      getAssignment: jest
        .fn()
        .mockResolvedValueOnce(assignment(ASHA))
        .mockReturnValueOnce(second.promise),
    });
    const { update, cachedAssignmentQueries } = await renderSheet(api);
    expect(await row(/^Asha.*current assignee/)).toBeOnTheScreen();
    change();
    await update();
    // The new scope is loading: the previous roster and handler are not shown while it waits.
    expect(await screen.findAllByRole('progressbar')).not.toHaveLength(0);
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
    expect(cachedAssignmentQueries()).toHaveLength(0);
    await act(async () => second.resolve(assignment(null)));
    expect(await row(/^Unassigned.*current assignee/)).toBeOnTheScreen();
    expect(api.getAssignment).toHaveBeenCalledTimes(2);
  });

  it('asks for the new workspace and conversation when either changes', async () => {
    const api = createApi();
    const { update } = await renderSheet(api);
    await row(/^Asha/);
    await update({ conversationId: OTHER_CONVERSATION });
    await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(2));
    expect(api.getAssignment).toHaveBeenLastCalledWith(
      { workspaceId: WORKSPACE, conversationId: OTHER_CONVERSATION },
      expect.anything()
    );
    mockAssignmentEnv.workspace = {
      id: OTHER_WORKSPACE,
      permissions: ['inbox.read', 'inbox.reply'],
    };
    await update({ conversationId: OTHER_CONVERSATION });
    await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(3));
    expect(api.listAssignableMembers).toHaveBeenLastCalledWith(OTHER_WORKSPACE, expect.anything());
  });

  it('treats a replaced API client as a new client and restarts', async () => {
    const first = createApi();
    const { update } = await renderSheet(first);
    await row(/^Asha/);
    const second = createApi({ getAssignment: jest.fn(async () => assignment(RAVI)) });
    await update({ api: second });
    expect(await row(/^Ravi.*current assignee/)).toBeOnTheScreen();
    expect(first.getAssignment).toHaveBeenCalledTimes(1);
    expect(second.getAssignment).toHaveBeenCalledTimes(1);
  });

  it('shows access lost without any request when the role cannot read the inbox', async () => {
    mockAssignmentEnv.workspace = { id: WORKSPACE, permissions: ['members.view'] };
    const api = createApi();
    const { cachedAssignmentQueries } = await renderSheet(api);
    expect(await screen.findByText(ACCESS_LOST)).toBeOnTheScreen();
    expect(api.getAssignment).not.toHaveBeenCalled();
    expect(api.listAssignableMembers).not.toHaveBeenCalled();
    expect(cachedAssignmentQueries()).toHaveLength(0);
  });
});

describe('AssignmentSheet coherence', () => {
  const incoherent: [string, () => void][] = [
    ['the session is refreshing', () => (mockAssignmentEnv.isRefetching = true)],
    ['the session is pending', () => (mockAssignmentEnv.isPending = true)],
    ['the session names another user', () => (mockAssignmentEnv.sessionUserId = 'someone-else')],
    ['the workspace selection is not ready', () => (mockAssignmentEnv.isSelectionReady = false)],
  ];
  const restore = () => {
    mockAssignmentEnv.isRefetching = false;
    mockAssignmentEnv.isPending = false;
    mockAssignmentEnv.sessionUserId = undefined;
    mockAssignmentEnv.isSelectionReady = true;
  };

  it.each(incoherent)(
    'hides the loaded roster at once, with no rows or banners, while %s, and reads again when verified',
    async (_label, breakIt) => {
      const api = createApi();
      const { update, cachedAssignmentQueries } = await renderSheet(api);
      expect(await row(/^Asha/)).toBeOnTheScreen();
      breakIt();
      await update();
      // Immediately after the render that saw the change: placeholders only, nothing cached is drawn.
      expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Unassigned/ })).toBeNull();
      expect(screen.queryByText('Saving assignment…')).toBeNull();
      expect(screen.getAllByRole('progressbar').length).toBeGreaterThan(0);
      expect(cachedAssignmentQueries()).toHaveLength(0);
      expect(api.getAssignment).toHaveBeenCalledTimes(1);
      restore();
      await update();
      expect(await row(/^Asha/)).toBeOnTheScreen();
      expect(api.getAssignment).toHaveBeenCalledTimes(2);
    }
  );

  it.each(incoherent)(
    'gives a save that finishes while %s no callback and no cache, then rereads once verified and the fresh press works',
    async (_label, breakIt) => {
      const pending = deferred<AssignConversationResult>();
      const changeAssignment = jest
        .fn()
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValue(changeResult(RAVI, 5));
      const getAssignment = jest
        .fn()
        .mockResolvedValueOnce(assignment(null, 3))
        .mockResolvedValue(assignment(ASHA, 4));
      const api = createApi({ changeAssignment, getAssignment });
      const { update, onClose, onChanged, cachedAssignmentQueries } = await renderSheet(api);
      await fireEvent.press(await row(/^Asha/));
      await screen.findByText('Saving assignment…');
      breakIt();
      await update();
      await act(async () => pending.resolve(changeResult(ASHA, 4)));
      expect(onClose).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
      expect(cachedAssignmentQueries()).toHaveLength(0);
      expect(getAssignment).toHaveBeenCalledTimes(1);
      restore();
      await update();
      // The verified sheet reads the truth: the earlier save is already in it, and the fresh press uses its revision.
      expect(await row(/^Asha.*current assignee/)).toBeOnTheScreen();
      expect(getAssignment).toHaveBeenCalledTimes(2);
      await fireEvent.press(await row(/^Ravi/));
      await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
      expect(changeAssignment).toHaveBeenLastCalledWith(expect.anything(), {
        assigneeMemberId: RAVI,
        expectedAssignmentRevision: 4,
      });
    }
  );
});

describe('AssignmentSheet refusal latch', () => {
  it.each([401, 403, 404])(
    'closes the content, drops the cache and refreshes workspaces once on a %i assignment read',
    async (status) => {
      const api = createApi({
        getAssignment: jest.fn().mockRejectedValue(new ApiError(status, 'x', 'x')),
      });
      const queryClient = createTestQueryClient();
      const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
      const { update, cachedAssignmentQueries, cachedMemberQueries } = await renderSheet(api, {
        queryClient,
      });
      expect(await screen.findByText(ACCESS_LOST)).toBeOnTheScreen();
      expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(cachedAssignmentQueries()).toHaveLength(0);
      expect(cachedMemberQueries()).toHaveLength(0);
      expect(
        invalidate.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'workspaces')
      ).toHaveLength(1);
      // Re-rendering the same scope never reads again; only a new scope can.
      await update();
      await update({ isOpen: false });
      await update({ isOpen: true });
      expect(api.getAssignment).toHaveBeenCalledTimes(1);
      expect(screen.getByText(ACCESS_LOST)).toBeOnTheScreen();
      mockAssignmentEnv.session = { id: 'session-2' };
      await update();
      await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(2));
    }
  );

  it('latches on a refused team list as well, even though the assignment loaded', async () => {
    const api = createApi({
      listAssignableMembers: jest.fn().mockRejectedValue(new ApiError(403, 'forbidden', 'x')),
    });
    const { cachedAssignmentQueries } = await renderSheet(api);
    expect(await screen.findByText(ACCESS_LOST)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Unassigned/ })).toBeNull();
    await waitFor(() => expect(cachedAssignmentQueries()).toHaveLength(0));
  });

  it('does not latch on a server or network failure and offers a retry', async () => {
    const api = createApi({
      getAssignment: jest
        .fn()
        .mockRejectedValueOnce(new ApiError(500, 'internal_error', 'x'))
        .mockResolvedValue(assignment(null)),
    });
    await renderSheet(api);
    expect(await screen.findByText(LOAD_FAILED)).toBeOnTheScreen();
    expect(screen.queryByText(ACCESS_LOST)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await row(/^Asha/)).toBeOnTheScreen();
  });

  it('hides the cached roster as soon as a refresh fails, and restores it on a successful retry', async () => {
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null))
      .mockRejectedValueOnce(new ApiError(500, 'internal_error', 'x'))
      .mockResolvedValue(assignment(ASHA, 5));
    const api = createApi({
      getAssignment,
      changeAssignment: jest.fn().mockRejectedValue(new ApiError(409, 'assignment_conflict', 'x')),
    });
    await renderSheet(api);
    await fireEvent.press(await row(/^Ravi/));
    // The conflict refetch failed: members are still cached, but no row may be offered beside the error.
    expect(await screen.findByText(LOAD_FAILED)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Ravi/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await row(/^Asha.*current assignee/)).toBeOnTheScreen();
    expect(api.changeAssignment).toHaveBeenCalledTimes(1);
  });

  it('latches when the change itself is refused as unauthenticated or missing', async () => {
    const api = createApi({
      changeAssignment: jest
        .fn()
        .mockRejectedValue(new ApiError(404, 'conversation_not_found', 'x')),
    });
    const queryClient = createTestQueryClient();
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    const { onClose, onChanged, cachedAssignmentQueries } = await renderSheet(api, { queryClient });
    await fireEvent.press(await row(/^Asha/));
    expect(await screen.findByText(ACCESS_LOST)).toBeOnTheScreen();
    expect(cachedAssignmentQueries()).toHaveLength(0);
    expect(
      invalidate.mock.calls.filter(([filter]) => filter?.queryKey?.[0] === 'workspaces')
    ).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });
});

describe('AssignmentSheet retained callbacks', () => {
  // Starts a save that stays in flight and returns the handle that settles it.
  async function startSlowSave(options: { onClose?: () => void; onChanged?: () => void } = {}) {
    const pending = deferred<AssignConversationResult>();
    const api = createApi({ changeAssignment: jest.fn(() => pending.promise) });
    const view = await renderSheet(api, options);
    await fireEvent.press(await row(/^Asha/));
    await screen.findByText('Saving assignment…');
    return { ...view, api, pending };
  }

  it('closes and caches the committed handler when the same open visit is still current', async () => {
    const { pending, onClose, onChanged, cachedAssignmentQueries } = await startSlowSave();
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(cachedAssignmentQueries()[0]!.state.data).toEqual(assignment(ASHA, 4));
  });

  it('does not close, cache, notify or read when the sheet was closed first', async () => {
    const {
      pending,
      update,
      api,
      onClose,
      onChanged,
      cachedAssignmentQueries,
      cachedMemberQueries,
    } = await startSlowSave();
    await update({ isOpen: false });
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(screen.queryByText('Saving assignment…')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(cachedAssignmentQueries()).toHaveLength(0);
    expect(cachedMemberQueries()).toHaveLength(0);
    expect(api.getAssignment).toHaveBeenCalledTimes(1);
  });

  it('does not let an old save close, notify or cache into a reopened sheet, which reads the truth again', async () => {
    const { pending, update, api, onClose, onChanged, cachedAssignmentQueries } =
      await startSlowSave();
    await update({ isOpen: false });
    await update({ isOpen: true });
    expect(await row(/^Asha/)).toBeOnTheScreen();
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(3));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    // Only a fresh read is cached, never the old save's result.
    await waitFor(() => expect(cachedAssignmentQueries()).toHaveLength(1));
    expect(cachedAssignmentQueries()[0]!.state.data).toEqual(assignment(null));
  });

  it('does nothing after the sheet unmounted', async () => {
    const { pending, unmount, onClose, onChanged, cachedAssignmentQueries } = await startSlowSave();
    await unmount();
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(cachedAssignmentQueries()).toHaveLength(0);
  });

  it('does nothing after the access scope was replaced', async () => {
    const { pending, update, onClose, onChanged, cachedAssignmentQueries } = await startSlowSave();
    mockAssignmentEnv.session = { id: 'session-2' };
    await update();
    await row(/^Asha/);
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(cachedAssignmentQueries()).toHaveLength(1);
    expect(cachedAssignmentQueries()[0]!.state.data).toEqual(assignment(null));
  });

  it('does nothing after access was refused while the save was in flight', async () => {
    const pending = deferred<AssignConversationResult>();
    const changeAssignment = jest.fn().mockReturnValueOnce(pending.promise);
    const api = createApi({
      changeAssignment,
      getAssignment: jest
        .fn()
        .mockResolvedValueOnce(assignment(null))
        .mockRejectedValue(new ApiError(403, 'forbidden', 'x')),
    });
    const { onClose, onChanged, update } = await renderSheet(api);
    await fireEvent.press(await row(/^Asha/));
    await screen.findByText('Saving assignment…');
    // A reopen refreshes the read, which is now refused and latches the visit.
    await update({ isOpen: false });
    await update({ isOpen: true });
    expect(await screen.findByText(ACCESS_LOST)).toBeOnTheScreen();
    await act(async () => pending.resolve(changeResult(ASHA, 4)));
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('ignores a committed result that names another conversation', async () => {
    const api = createApi({
      changeAssignment: jest.fn(async () => ({
        ...changeResult(ASHA, 4),
        conversationId: OTHER_CONVERSATION,
      })),
    });
    const { onClose, onChanged, cachedAssignmentQueries } = await renderSheet(api);
    await fireEvent.press(await row(/^Asha/));
    await waitFor(() => expect(api.changeAssignment).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText('Saving assignment…')).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(cachedAssignmentQueries()[0]!.state.data).toEqual(assignment(null));
  });

  it('sends the revision on screen, so a stale view after A to B to A is refused by the server, not guessed here', async () => {
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(ASHA, 1))
      .mockResolvedValue(assignment(ASHA, 3));
    const changeAssignment = jest
      .fn()
      .mockRejectedValueOnce(new ApiError(409, 'assignment_conflict', 'x'))
      .mockResolvedValueOnce(changeResult(RAVI, 4));
    const api = createApi({ getAssignment, changeAssignment });
    await renderSheet(api);
    await fireEvent.press(await row(/^Ravi/));
    expect(api.changeAssignment).toHaveBeenCalledWith(expect.anything(), {
      assigneeMemberId: RAVI,
      expectedAssignmentRevision: 1,
    });
    // The refetch shows the same handler at a newer revision, and the next choice uses it.
    await waitFor(() => expect(getAssignment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Ravi/ })).toBeEnabled());
    await fireEvent.press(screen.getByRole('button', { name: /^Ravi/ }));
    await waitFor(() =>
      expect(api.changeAssignment).toHaveBeenLastCalledWith(expect.anything(), {
        assigneeMemberId: RAVI,
        expectedAssignmentRevision: 3,
      })
    );
    expect(MEMBERS).toHaveLength(3);
  });
});
