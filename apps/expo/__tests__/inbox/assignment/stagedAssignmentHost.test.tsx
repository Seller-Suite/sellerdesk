import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { useLayoutEffect, type PropsWithChildren } from 'react';
import { createRootSessionAuthority } from '@/auth/rootSessionAuthority';
import { RootSessionDispatchProvider } from '@/auth/rootSessionDispatch';

import { StagedAssignmentHost } from '@/inbox/assignment/stagedAssignmentHost';
import { createAssignmentOpeningProof } from '@/inbox/assignment/stagedOpening';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import {
  ASHA,
  CONVERSATION,
  ME,
  MEMBERS,
  OTHER_CONVERSATION,
  WORKSPACE,
  setWindowWidth,
} from '../../utils/assignmentSheetHarness';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createTestQueryClient } from '../../utils/shellTestProviders';
import { installFakeBrowser } from '../../utils/fakeBrowser';

const permissions = permissionsForRole(WorkspaceRole.AGENT);
const mockSession = {
  data: { user: { id: 'user-a' }, session: { id: 'session-a', userId: 'user-a' } },
  isPending: false,
  isRefetching: false,
  error: null,
};
const mockSelection = createWorkspaceSelectionProof();
const mockScope = {
  selectedWorkspace: { id: WORKSPACE, permissions },
  isSelectionReady: true,
  selectionProof: mockSelection.proof,
};
const mockAtom = { get: () => mockSession, listen: () => () => undefined };
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        get session() {
          return mockAtom;
        },
      },
    },
  },
}));
jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: () => mockScope }));
jest.mock(
  'react-native-safe-area-context',
  () => jest.requireActual('react-native-safe-area-context/jest/mock').default
);
configure({ asyncUtilTimeout: 10000 });

async function setup(enabled?: boolean, delayedRoot = false) {
  const opening = createAssignmentOpeningProof();
  opening.open(WORKSPACE, CONVERSATION);
  const fixture = createRootSessionProofFixture(() => mockSession);
  // The actual root publishes the request registration in its parent layout effect.
  const proof = createRootSessionAuthority(mockAtom).getSnapshot();
  let committed = false;
  function DelayedRoot({ children }: PropsWithChildren) {
    useLayoutEffect(() => {
      committed = true;
      return () => {
        committed = false;
      };
    }, []);
    return (
      <RootSessionDispatchProvider
        proof={proof}
        isCurrent={(candidate) => committed && candidate === proof}
      >
        {children}
      </RootSessionDispatchProvider>
    );
  }
  const Root = delayedRoot ? DelayedRoot : fixture.Wrapper;
  const fetchMock = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith('/write-capabilities'))
      return Response.json({
        workspaceId: WORKSPACE,
        memberId: ME,
        permissions,
        currency: 'INR',
        canCreateOrder: true,
        canCreateProduct: false,
        canAdjustStock: false,
      });
    const conversationId = path.includes(OTHER_CONVERSATION) ? OTHER_CONVERSATION : CONVERSATION;
    const proof = { workspaceId: WORKSPACE, memberId: ME };
    if (path.endsWith('/actor-bound-members'))
      return Response.json({ ...proof, conversationId, members: MEMBERS });
    if (path.endsWith('/assignment/actor-bound'))
      return Response.json({
        ...proof,
        assignment: { conversationId, assigneeMemberId: null, assignmentRevision: 3 },
      });
    if (path.endsWith('/assignee/actor-bound')) {
      expect(JSON.parse(String(init?.body))).toEqual({
        expectedMemberId: ME,
        assigneeMemberId: ASHA,
        expectedAssignmentRevision: 3,
      });
      return Response.json({
        ...proof,
        result: { conversationId, assigneeMemberId: ASHA, assignmentRevision: 4, changed: true },
      });
    }
    throw new Error('Unexpected route');
  });
  const client = createApiClient('http://api.test', { fetch: fetchMock });
  mockSelection.commit(WORKSPACE, [...permissions].sort().join(','), {
    userId: 'user-a',
    sessionId: 'session-a',
    client,
  });
  const queryClient = createTestQueryClient();
  const onChanged = jest.fn();
  const onClose = jest.fn();
  const view = await render(
    <Root>
      <ApiClientProvider client={client}>
        <QueryClientProvider client={queryClient}>
          <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
            <StagedAssignmentHost
              enabled={enabled}
              openingProof={opening.proof}
              onClose={onClose}
              onChanged={onChanged}
            />
          </ThemeModeProvider>
        </QueryClientProvider>
      </ApiClientProvider>
    </Root>
  );
  return { view, opening, fetchMock, onChanged, queryClient };
}

it('is default off and does not request capabilities or private rows', async () => {
  const { view, fetchMock, queryClient } = await setup();
  expect(view.toJSON()).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  await view.unmount();
  queryClient.clear();
});

it('does not guess connectivity on native', async () => {
  expect(Platform.OS).not.toBe('web');
  const { view, fetchMock, queryClient } = await setup(true);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
  await view.unmount();
  queryClient.clear();
});

it.each([393, 1280])(
  'loads and assigns through exact actor-bound endpoints at width %i',
  async (width) => {
    const browser = installFakeBrowser();
    const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const fakeWindow = { addEventListener: jest.fn(), removeEventListener: jest.fn() };
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    onlineManager.setOnline(true);
    setWindowWidth(width);
    try {
      const { view, opening, fetchMock, onChanged, queryClient } = await setup(
        true,
        width === 1280
      );
      try {
        const row = await screen.findByRole('button', { name: /^Asha/ });
        await fireEvent.press(row);
        await waitFor(() =>
          expect(onChanged).toHaveBeenCalledWith(
            expect.objectContaining({
              conversationId: CONVERSATION,
              assigneeMemberId: ASHA,
              assignmentRevision: 4,
            })
          )
        );
        expect(
          fetchMock.mock.calls.filter(([url]) => String(url).includes('/assignee/actor-bound'))
        ).toHaveLength(1);
        await act(async () => {
          opening.open(WORKSPACE, OTHER_CONVERSATION);
          opening.open(WORKSPACE, CONVERSATION);
        });
        await waitFor(() =>
          expect(
            fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/write-capabilities'))
              .length
          ).toBeGreaterThanOrEqual(2)
        );
        await act(async () => opening.retire());
        expect(screen.queryByRole('button', { name: /^Asha/ })).toBeNull();
      } finally {
        await view.unmount();
        queryClient.clear();
      }
    } finally {
      browser.restore();
      if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
      else Reflect.deleteProperty(globalThis, 'window');
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  }
);
