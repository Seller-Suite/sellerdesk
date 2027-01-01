import { ApiError } from '@repo/api-client';
import type { AssignConversationResult } from '@repo/contracts';
import { configure, fireEvent, screen, waitFor } from '@testing-library/react-native';

import {
  ASHA,
  CONVERSATION,
  MEMBERS,
  NARROW,
  RAVI,
  WORKSPACE,
  assignment,
  changeResult,
  createApi,
  renderSheet,
  resetAssignmentEnv,
  mockAssignmentEnv,
  setWindowWidth,
} from '../../utils/assignmentSheetHarness';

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

beforeEach(resetAssignmentEnv);

const rowByName = (name: RegExp | string) => screen.findByRole('button', { name });

describe('AssignmentSheet', () => {
  afterAll(() => setWindowWidth(NARROW));

  it('makes no request while closed', async () => {
    const api = createApi();
    await renderSheet(api, { isOpen: false });
    expect(api.getAssignment).not.toHaveBeenCalled();
    expect(api.listAssignableMembers).not.toHaveBeenCalled();
    expect(screen.queryByText('Assign conversation')).toBeNull();
  });

  it('shows a loading placeholder, then unassigned, the caller first and every active member', async () => {
    let release: (value: ReturnType<typeof assignment>) => void = () => undefined;
    const api = createApi({
      getAssignment: jest.fn(
        () => new Promise<ReturnType<typeof assignment>>((resolve) => (release = resolve))
      ),
    });
    await renderSheet(api);
    expect(screen.getAllByRole('progressbar').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
    release(assignment(null));
    expect(await rowByName(/^Unassigned/)).toBeOnTheScreen();
    expect(screen.queryByRole('progressbar')).toBeNull();
    const names = screen.getAllByRole('button').map((row) => row.props.accessibilityLabel);
    expect(names.filter(Boolean)).toEqual(
      expect.arrayContaining([
        'Unassigned, Nobody is handling this conversation, current assignee',
        'Meera, You, Agent',
        'Asha, Moderator',
        'Ravi, Admin',
      ])
    );
    expect(api.getAssignment).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, conversationId: CONVERSATION },
      expect.anything()
    );
  });

  it('assigns the chosen member naming the handler it saw, then reports the change and closes', async () => {
    const api = createApi({ getAssignment: jest.fn(async () => assignment(ASHA)) });
    const { onChanged, onClose, queryClient } = await renderSheet(api);
    await fireEvent.press(await rowByName(/^Ravi/));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(api.changeAssignment).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, conversationId: CONVERSATION },
      { assigneeMemberId: RAVI, expectedAssignmentRevision: 3 }
    );
    expect(onChanged).toHaveBeenCalledWith(
      expect.objectContaining({ assigneeMemberId: RAVI, assignmentRevision: 4 })
    );
    const cached = queryClient.getQueriesData({ queryKey: ['inboxAssignment'] });
    expect(cached).toHaveLength(1);
    expect(cached[0]![1]).toEqual(assignment(RAVI, 4));
    expect(cached[0]![0]).toEqual(expect.arrayContaining([WORKSPACE, CONVERSATION]));
  });

  it('unassigns through the unassigned row and cannot re-pick the current handler', async () => {
    const api = createApi({ getAssignment: jest.fn(async () => assignment(ASHA)) });
    const { onClose } = await renderSheet(api);
    expect(await rowByName(/^Asha.*current assignee/)).toBeDisabled();
    await fireEvent.press(await rowByName(/^Unassigned/));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.changeAssignment).toHaveBeenCalledWith(expect.anything(), {
      assigneeMemberId: null,
      expectedAssignmentRevision: 3,
    });
  });

  it('lets a caller without the reply permission read but not change assignments', async () => {
    mockAssignmentEnv.workspace = { id: WORKSPACE, permissions: ['inbox.read'] };
    const api = createApi({ getAssignment: jest.fn(async () => assignment(ASHA)) });
    await renderSheet(api);
    expect(
      await screen.findByText(
        'You can see who handles this conversation, but you cannot change it.'
      )
    ).toBeOnTheScreen();
    const ravi = await rowByName(/^Ravi/);
    expect(ravi).toBeDisabled();
    await fireEvent.press(ravi);
    expect(api.changeAssignment).not.toHaveBeenCalled();
  });

  it('shows a conflict, refreshes the current handler and keeps the sheet open', async () => {
    const getAssignment = jest
      .fn()
      .mockResolvedValueOnce(assignment(null))
      .mockResolvedValue(assignment(ASHA, 5));
    const api = createApi({
      getAssignment,
      changeAssignment: jest.fn().mockRejectedValue(new ApiError(409, 'assignment_conflict', 'x')),
    });
    const { onClose, onChanged } = await renderSheet(api);
    await fireEvent.press(await rowByName(/^Ravi/));
    expect(
      await screen.findByText(
        'Someone just changed this conversation. The list now shows the current assignee.'
      )
    ).toBeOnTheScreen();
    expect(await rowByName(/^Asha.*current assignee/)).toBeOnTheScreen();
    expect(getAssignment).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('refreshes the team when the chosen member is no longer available', async () => {
    const listAssignableMembers = jest
      .fn()
      .mockResolvedValueOnce(MEMBERS)
      .mockResolvedValue(MEMBERS.filter((entry) => entry.id !== RAVI));
    const api = createApi({
      listAssignableMembers,
      changeAssignment: jest.fn().mockRejectedValue(new ApiError(422, 'assignee_unavailable', 'x')),
    });
    await renderSheet(api);
    await fireEvent.press(await rowByName(/^Ravi/));
    expect(
      await screen.findByText(
        'That person is no longer available. The team list has been refreshed.'
      )
    ).toBeOnTheScreen();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Ravi/ })).toBeNull());
    expect(listAssignableMembers).toHaveBeenCalledTimes(2);
  });

  it('keeps the sheet open on a network failure and succeeds on retry', async () => {
    const changeAssignment = jest
      .fn()
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValue(changeResult(ASHA));
    const api = createApi({ changeAssignment });
    const { onClose } = await renderSheet(api);
    await fireEvent.press(await rowByName(/^Asha/));
    expect(
      await screen.findByText(
        'We could not verify whether the assignment was saved. Review the current assignee before trying again.'
      )
    ).toBeOnTheScreen();
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(api.getAssignment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.listAssignableMembers).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole('button', { name: /^Asha/ })).toBeEnabled());
    await fireEvent.press(await rowByName(/^Asha/));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText(/could not verify/)).toBeNull());
    expect(changeAssignment).toHaveBeenCalledTimes(2);
  });

  it('closes the sheet’s content when the server refuses the change as forbidden', async () => {
    const api = createApi({
      changeAssignment: jest.fn().mockRejectedValue(new ApiError(403, 'forbidden', 'x')),
    });
    await renderSheet(api);
    await fireEvent.press(await rowByName(/^Asha/));
    expect(
      await screen.findByText('You no longer have access to this conversation’s assignment.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
  });

  it('locks every choice while a save is in flight and sends it once', async () => {
    let finish: (value: AssignConversationResult) => void = () => undefined;
    const changeAssignment = jest.fn(
      () => new Promise<AssignConversationResult>((resolve) => (finish = resolve))
    );
    const api = createApi({ changeAssignment });
    await renderSheet(api);
    const asha = await rowByName(/^Asha/);
    await fireEvent.press(asha);
    expect(await screen.findByText('Saving assignment…')).toBeOnTheScreen();
    expect(await rowByName(/^Ravi/)).toBeDisabled();
    await fireEvent.press(await rowByName(/^Ravi/));
    expect(changeAssignment).toHaveBeenCalledTimes(1);
    finish(changeResult(ASHA));
    await waitFor(() => expect(screen.queryByText('Saving assignment…')).toBeNull());
  });

  it('shows a retry when the team cannot be loaded and recovers', async () => {
    const listAssignableMembers = jest
      .fn()
      .mockRejectedValueOnce(new ApiError(500, 'internal_error', 'x'))
      .mockResolvedValue(MEMBERS);
    const api = createApi({ listAssignableMembers });
    await renderSheet(api);
    expect(
      await screen.findByText('We could not load the team. Check your connection and try again.')
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await rowByName(/^Asha/)).toBeOnTheScreen();
  });

  it('shows a former member as the current, non-selectable handler', async () => {
    const gone = '44444444-4444-4444-8444-444444444444';
    const api = createApi({ getAssignment: jest.fn(async () => assignment(gone)) });
    await renderSheet(api);
    const former = await rowByName(/^Former team member.*current assignee/);
    expect(former).toBeDisabled();
    expect(screen.queryByText(gone)).toBeNull();
    await fireEvent.press(await rowByName(/^Unassigned/));
    await waitFor(() =>
      expect(api.changeAssignment).toHaveBeenCalledWith(expect.anything(), {
        assigneeMemberId: null,
        expectedAssignmentRevision: 3,
      })
    );
  });

  it('closes from the close control without sending a change', async () => {
    const api = createApi();
    const { onClose } = await renderSheet(api);
    await fireEvent.press(await screen.findByRole('button', { name: 'Close assignment' }));
    expect(onClose).toHaveBeenCalled();
    expect(api.changeAssignment).not.toHaveBeenCalled();
  });
});
