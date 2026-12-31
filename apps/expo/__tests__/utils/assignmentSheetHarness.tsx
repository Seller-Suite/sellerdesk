import { WorkspaceRole, type WorkspaceMember } from '@repo/contracts';
import { ThemeModeProvider, type ThemeModeStorage } from '@repo/ui';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import { AssignmentSheet } from '@/inbox/assignment/assignmentSheet';
import type { AssignmentSheetProps, InboxAssignmentApi } from '@/inbox/assignment/types';

import { createTestQueryClient } from './shellTestProviders';

export const WORKSPACE = '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60';
export const OTHER_WORKSPACE = '5e5e5e5e-5e5e-4e5e-8e5e-5e5e5e5e5e5e';
export const CONVERSATION = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
export const OTHER_CONVERSATION = 'c1c1c1c1-c1c1-4c1c-8c1c-c1c1c1c1c1c1';
export const ME = '11111111-1111-4111-8111-111111111111';
export const ASHA = '22222222-2222-4222-8222-222222222222';
export const RAVI = '33333333-3333-4333-8333-333333333333';
export const NARROW = 393;
export const WIDE = 1280;

export const member = (id: string, displayName: string, role: WorkspaceRole): WorkspaceMember => ({
  id,
  displayName,
  role,
  joinedAt: '2026-05-01T10:00:00.000Z',
});
export const MEMBERS = [
  member(ME, 'Meera', WorkspaceRole.AGENT),
  member(ASHA, 'Asha', WorkspaceRole.MODERATOR),
  member(RAVI, 'Ravi', WorkspaceRole.ADMIN),
];

/** The mutable session and workspace selection the mocked auth client and workspace context read on every render. */
export const mockAssignmentEnv: {
  user: { id: string } | null;
  session: { id: string } | null;
  /** The user id the session names; undefined means it matches the signed-in user, as a coherent session does. */
  sessionUserId: string | undefined;
  isPending: boolean;
  isRefetching: boolean;
  error: Error | null;
  isSelectionReady: boolean;
  workspace: { id: string; permissions: string[] } | undefined;
} = {
  user: null,
  session: null,
  sessionUserId: undefined,
  isPending: false,
  isRefetching: false,
  error: null,
  isSelectionReady: true,
  workspace: undefined,
};

// Puts the mocked session and workspace back to a signed-in agent who may read and reply in the fixture workspace.
export function resetAssignmentEnv() {
  mockAssignmentEnv.user = { id: 'user-1' };
  mockAssignmentEnv.session = { id: 'session-1' };
  mockAssignmentEnv.sessionUserId = undefined;
  mockAssignmentEnv.isPending = false;
  mockAssignmentEnv.isRefetching = false;
  mockAssignmentEnv.error = null;
  mockAssignmentEnv.isSelectionReady = true;
  mockAssignmentEnv.workspace = { id: WORKSPACE, permissions: ['inbox.read', 'inbox.reply'] };
}

// The value the mocked auth client returns for useSession.
export function mockUseSession() {
  const { user, session, sessionUserId, isPending, isRefetching, error } = mockAssignmentEnv;
  return {
    data: user
      ? { user, session: session ? { ...session, userId: sessionUserId ?? user.id } : null }
      : null,
    isPending,
    isRefetching,
    error,
  };
}

// The value the mocked workspace context returns.
export function mockUseWorkspaceContext() {
  return {
    selectedWorkspace: mockAssignmentEnv.workspace,
    isSelectionReady: mockAssignmentEnv.isSelectionReady,
  };
}

export const assignment = (assigneeMemberId: string | null, assignmentRevision = 3) => ({
  conversationId: CONVERSATION,
  assigneeMemberId,
  assignmentRevision,
});

export const changeResult = (assigneeMemberId: string | null, assignmentRevision = 4) => ({
  ...assignment(assigneeMemberId, assignmentRevision),
  changed: true,
});

// Sets the window width, which picks between the bottom sheet and the centred dialog.
export function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

// Builds a synthetic API whose calls each test can script.
export function createApi(overrides: Partial<InboxAssignmentApi> = {}) {
  const api = {
    getAssignment: jest.fn(async () => assignment(null)),
    listAssignableMembers: jest.fn(async () => MEMBERS),
    changeAssignment: jest.fn(async (_scope, input) => changeResult(input.assigneeMemberId)),
    ...overrides,
  };
  return api satisfies InboxAssignmentApi;
}

type RenderOptions = {
  width?: number;
  isOpen?: boolean;
  /** Supplied when a test must observe the client before the sheet first renders. */
  queryClient?: QueryClient;
  conversationId?: string;
  onClose?: () => void;
  onChanged?: AssignmentSheetProps['onChanged'];
};

// Renders the sheet under the theme and query providers the app uses; `update` re-renders it with changed props or after the mocked environment changed.
export async function renderSheet(api: InboxAssignmentApi, options: RenderOptions = {}) {
  setWindowWidth(options.width ?? NARROW);
  const queryClient = options.queryClient ?? createTestQueryClient();
  const themeStorage: ThemeModeStorage = { read: () => 'light', write: jest.fn() };
  function Providers({ children }: PropsWithChildren) {
    return (
      <ThemeModeProvider storage={themeStorage}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </ThemeModeProvider>
    );
  }
  const onClose = options.onClose ?? jest.fn();
  const onChanged = options.onChanged ?? jest.fn();
  const element = (next: Partial<AssignmentSheetProps> = {}) => (
    <AssignmentSheet
      api={api}
      conversationId={options.conversationId ?? CONVERSATION}
      currentMemberId={ME}
      isOpen={options.isOpen ?? true}
      onChanged={onChanged}
      onClose={onClose}
      {...next}
    />
  );
  const view = await render(element(), { wrapper: Providers });
  return {
    ...view,
    queryClient,
    onClose,
    onChanged,
    update: async (next: Partial<AssignmentSheetProps> = {}) => view.rerender(element(next)),
    // The assignment and member queries this sheet family still retains data or an error for. A disabled observer may keep an
    // empty pending shell while mounted; that holds nothing and is not counted.
    cachedAssignmentQueries: () =>
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['inboxAssignment'] })
        .filter(retainsResult),
    cachedMemberQueries: () =>
      queryClient
        .getQueryCache()
        .findAll({ queryKey: ['inboxAssignableMembers'] })
        .filter(retainsResult),
  };
}

// Reports whether a cached query holds a loaded value or a failure.
function retainsResult(query: { state: { data: unknown; error: unknown } }) {
  return query.state.data !== undefined || query.state.error !== null;
}
