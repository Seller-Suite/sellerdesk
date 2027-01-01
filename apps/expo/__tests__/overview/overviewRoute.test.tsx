import { ApiError } from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import {
  notifyManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useEffect, useLayoutEffect, type PropsWithChildren } from 'react';
import { Dimensions, Platform } from 'react-native';
import type { TestInstance } from 'test-renderer';

import OverviewRoute from '@/app/(workspace)/home';
import { OVERVIEW_NATIVE_CONNECTIVITY_PROVEN } from '@/overview/constants';
import { createWorkspaceSelectionProof } from '@/shell/selectionProof';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';

import {
  AGENT_PERMISSIONS,
  OVERVIEW_OTHER_WORKSPACE_ID,
  OVERVIEW_MEMBER_ID,
  OVERVIEW_WORKSPACE_ID,
  buildCapabilities,
  buildChecks,
  buildHealth,
  buildSelectedWorkspace,
} from '../utils/overviewFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

type MockWorkspace = ReturnType<typeof buildSelectedWorkspace>;
type MockUser = {
  id: string;
  name: string;
  email: string;
  username?: string;
  emailVerified: boolean;
  role?: string;
};

let mockWorkspace: MockWorkspace | undefined;
let mockSelectionReady: boolean;
let mockUser: MockUser | undefined;
let mockSessionId: string;
let mockSessionUserId: string;
let mockPending: boolean;
let mockRefetching: boolean;
let mockSessionError: Error | undefined;
let mockApiClient: object;
const mockPush = jest.fn();
const mockSignOut = jest.fn();
const mockGetSession = jest.fn();
let sessionSequence = 0;
let proofFixture: ReturnType<typeof createRootSessionProofFixture>;
const mockCapabilities = jest.fn();
const mockReadiness = jest.fn();
let mockStrictReadMounted = true;
let mockSelection: ReturnType<typeof createWorkspaceSelectionProof>;
let mockFocusCallback: (() => void | (() => void)) | undefined;
let mockBlur: (() => void) | undefined;
const mockAtomListeners = new Set<() => void>();
const mockReadSession = () => ({
  isPending: mockPending,
  isRefetching: mockRefetching,
  error: mockSessionError,
  data: mockUser
    ? { user: mockUser, session: { id: mockSessionId, userId: mockSessionUserId } }
    : null,
});
const mockSessionAtom = {
  get: mockReadSession,
  listen: (listener: () => void) => {
    mockAtomListeners.add(listener);
    return () => {
      mockAtomListeners.delete(listener);
    };
  },
};
function mockCommitSelection() {
  if (!mockSelectionReady || !mockWorkspace || !mockUser) return mockSelection.retire();
  mockSelection.commit(mockWorkspace.id, [...mockWorkspace.permissions].sort().join(','), {
    userId: mockUser.id,
    sessionId: mockSessionId,
    client: mockApiClient,
  });
}
const mockStrictClient = { request: jest.fn() };
jest.mock('@/overview/constants', () => ({
  ...jest.requireActual('@/overview/constants'),
  overviewActorBoundReadinessMounted: () => mockStrictReadMounted,
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (callback: () => void | (() => void)) => {
    jest.requireActual('react').useLayoutEffect(() => {
      mockFocusCallback = callback;
      const cleanup = callback();
      mockBlur = typeof cleanup === 'function' ? cleanup : undefined;
      return () => {
        mockBlur?.();
        mockBlur = undefined;
        mockFocusCallback = undefined;
      };
    }, [callback]);
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({
    selectedWorkspace: mockWorkspace,
    isSelectionReady: mockSelectionReady,
    selectionProof: mockSelection.proof,
  }),
}));
jest.mock('@/lib/authClient', () => ({
  authClient: {
    $store: {
      atoms: {
        session: {
          get: () => mockReadSession(),
          listen: (listener: () => void) => mockSessionAtom.listen(listener),
        },
      },
    },
    signOut: (...args: unknown[]) => mockSignOut(...args),
    getSession: (...args: unknown[]) => mockGetSession(...args),
    useSession: () => ({
      isPending: mockPending,
      isRefetching: mockRefetching,
      error: mockSessionError,
      refetch: jest.fn().mockResolvedValue(undefined),
      data: mockUser
        ? { user: mockUser, session: { id: mockSessionId, userId: mockSessionUserId } }
        : undefined,
    }),
  },
}));
jest.mock('@repo/api-client', () => ({
  ApiError: jest.requireActual('@repo/api-client').ApiError,
  useApiClient: () => mockApiClient,
  getWorkspaceWriteCapabilities: (...args: unknown[]) => mockCapabilities(...args),
  getReceiptHealth: jest.fn(() => {
    throw new Error('Legacy GET must never be used by the actual route');
  }),
  createActorBoundReceiptHealthClient: () => mockStrictClient,
  readActorBoundReceiptHealth: async (
    client: object,
    attempt: { memberId: string; workspaceId: string },
    isCurrent: (attempt: object) => boolean,
    options: unknown
  ) => ({
    memberId: attempt.memberId,
    health: await mockReadiness(client, attempt, isCurrent, options),
  }),
}));

let client: QueryClient;

/** Real React Query with in-memory defaults; the transport is always synthetic. */
function Wrapper({ children }: PropsWithChildren) {
  useEffect(() => () => client.clear(), []);
  useLayoutEffect(mockCommitSelection, [
    mockSelectionReady,
    mockWorkspace,
    mockApiClient,
    mockSessionId,
    mockUser?.id,
  ]);

  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={client}>
        <proofFixture.Wrapper>{children}</proofFixture.Wrapper>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

// Sets the window width that the Overview reads through useWindowDimensions.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

let platformOs: { restore: () => void };

afterEach(() => {
  onlineManager.setOnline(true);
  platformOs.restore();
  mockAtomListeners.clear();
});

beforeEach(() => {
  platformOs = jest.replaceProperty(Platform, 'OS', 'web');
  Object.defineProperty(
    globalThis.navigator ?? (globalThis.navigator = {} as Navigator),
    'onLine',
    { value: true, configurable: true }
  );
  mockSelection = createWorkspaceSelectionProof();
  mockStrictReadMounted = true;
  onlineManager.setOnline(true);
  jest.clearAllMocks();
  mockCapabilities.mockReset();
  mockReadiness.mockReset();
  mockSignOut.mockReset();
  mockGetSession.mockReset();
  proofFixture = createRootSessionProofFixture(() => ({
    isPending: mockPending,
    isRefetching: mockRefetching,
    error: mockSessionError,
    data: mockUser
      ? { user: mockUser, session: { id: mockSessionId, userId: mockSessionUserId } }
      : null,
  }));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setWindowWidth(1280);
  mockUser = {
    id: 'user-1',
    name: 'TEST-ONLY Asha Seller',
    email: 'asha@example.test',
    username: 'asha_shop',
    emailVerified: true,
  };
  mockSessionId = `session-${++sessionSequence}`;
  mockSessionUserId = 'user-1';
  mockPending = false;
  mockRefetching = false;
  mockSessionError = undefined;
  mockApiClient = { synthetic: 1 };
  mockSelectionReady = true;
  mockWorkspace = buildSelectedWorkspace();
  mockCapabilities.mockResolvedValue(buildCapabilities());
  mockReadiness.mockResolvedValue(buildHealth());
});

describe('settled owner session', () => {
  it('shows the selected business, what is available, readiness and permitted links from the real GET readers', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-layout-wide')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Name: TEST-ONLY Saree House')).toBeOnTheScreen();
    expect(screen.getByLabelText('Your role: Owner')).toBeOnTheScreen();
    expect(screen.getByLabelText('Timezone: Asia/Kolkata')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(screen.getByLabelText('Add products: Available')).toBeOnTheScreen();
    expect(screen.getByLabelText('Adjust stock: Not available')).toBeOnTheScreen();
    expect(screen.getByLabelText('Currency: INR')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(screen.getByText(/not verified from here/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Meta permissions: Not checked')).toBeOnTheScreen();
    expect(screen.getByLabelText('Webhook verify token: Passed')).toBeOnTheScreen();
    expect(screen.getByText('Checked 30 Dec 2026, 3:30 pm')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledWith(
      mockApiClient,
      OVERVIEW_WORKSPACE_ID,
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(mockReadiness).toHaveBeenCalledWith(
      mockStrictClient,
      expect.objectContaining({ workspaceId: OVERVIEW_WORKSPACE_ID, memberId: OVERVIEW_MEMBER_ID }),
      expect.any(Function),
      expect.objectContaining({ signal: expect.anything() })
    );
    for (const name of [
      'Unified Inbox',
      'Orders',
      'Products',
      'Inventory',
      'Customers',
      'Team',
      'Business settings',
    ]) {
      expect(screen.getByRole('button', { name: `Open ${name}` })).toBeOnTheScreen();
    }
  });

  it('says the currency is not set when the server has no valid one and nothing is available', async () => {
    mockCapabilities.mockResolvedValue(
      buildCapabilities({
        currency: null,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Currency: Not set')).toBeOnTheScreen();
    expect(screen.getByLabelText('Create orders: Not available')).toBeOnTheScreen();
  });

  it('shows no sales or performance figures', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Channels: 2');
    expect(screen.queryByText(/revenue|sales|conversion|growth/i)).toBeNull();
  });

  it('marks a failing check and states that attention is needed', async () => {
    mockReadiness.mockResolvedValue(
      buildHealth({ overall: 'attention', checks: buildChecks({ receiveLoop: 'attention' }) })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Message receive loop: Needs attention')).toBeOnTheScreen();
    expect(screen.getByText(/needs attention before messages can be relied on/)).toBeOnTheScreen();
  });

  it('only claims Meta is verified when the server says the provider side is verified', async () => {
    mockReadiness.mockResolvedValue(
      buildHealth({
        overall: 'ready',
        providerVerification: 'verified',
        checks: buildChecks({ providerPermissions: 'ok', appReview: 'ok' }),
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('All checks passed, including Meta.')).toBeOnTheScreen();
  });

  it('labels every panel as a heading for assistive technology', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Channels: 2');
    const headings = screen.getAllByRole('header').map((node) => node.props.children);
    expect(headings).toEqual(
      expect.arrayContaining([
        'Overview',
        'Business',
        'What is available now',
        'Channel setup readiness',
        'Go to',
        'Account',
      ])
    );
  });
});

describe('source-backed attention queue', () => {
  it('shows only actual flagged readiness checks without another request or business metric', async () => {
    mockReadiness.mockResolvedValue(
      buildHealth({
        overall: 'attention',
        checks: buildChecks({ receiveLoop: 'attention', receiptBacklog: 'attention' }),
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const flagged = await screen.findByTestId('overview-attention-receiveLoop');
    expect(within(flagged).getByText('Message receive loop')).toBeOnTheScreen();
    expect(within(flagged).getByText('Channel setup readiness')).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('overview-attention-receiptBacklog')).getByText('Message backlog')
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-attention-appReview')).toBeNull();
    expect(screen.queryByTestId('overview-attention-webhookVerifyToken')).toBeNull();
    expect(screen.queryByTestId('overview-attention-empty')).toBeNull();
    expect(
      within(screen.getByTestId('overview-attention')).getByText(
        'Current channel setup checks only. Business-wide activity and date-based totals are not available yet.'
      )
    ).toBeOnTheScreen();
    expect(mockReadiness).toHaveBeenCalledTimes(1);
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
    // Existing workflow navigation is truthful: only an existing permitted route opens.
    await fireEvent.press(screen.getByRole('button', { name: 'Open Unified Inbox' }));
    expect(mockPush).toHaveBeenLastCalledWith('/inbox');
  });

  it('names the limited empty snapshot and never reports unchecked provider checks as passed', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-attention-empty')).toHaveTextContent(
      'No attention flags in the current channel setup snapshot.'
    );
    expect(
      within(screen.getByTestId('overview-attention')).getByText(
        'Unchecked provider checks are not confirmed as passed.'
      )
    ).toBeOnTheScreen();
  });

  it('hides attention flags on a later failed refetch and shows only the new settled snapshot', async () => {
    mockReadiness.mockResolvedValue(
      buildHealth({ overall: 'attention', checks: buildChecks({ receiveLoop: 'attention' }) })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByTestId('overview-attention-receiveLoop');
    mockReadiness.mockRejectedValue(new ApiError(500, 'internal_error', 'synthetic'));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-overview'] });
    });
    expect(screen.queryByTestId('overview-attention-receiveLoop')).toBeNull();
    expect(screen.queryByTestId('overview-attention-empty')).toBeNull();
    expect(
      within(screen.getByTestId('overview-attention')).getByText(
        'Current attention items could not be checked. See channel setup readiness below.'
      )
    ).toBeOnTheScreen();
    mockReadiness.mockResolvedValue(buildHealth());
    await fireEvent.press(
      screen.getByRole('button', { name: 'Try again: Channel setup readiness' })
    );
    expect(await screen.findByTestId('overview-attention-empty')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-attention-receiveLoop')).toBeNull();
  });

  it('does not show a stale flag or an empty claim while offline or revalidating', async () => {
    setWindowWidth(390);
    mockReadiness.mockResolvedValue(
      buildHealth({ overall: 'attention', checks: buildChecks({ receiveLoop: 'attention' }) })
    );
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-attention-receiveLoop')).toBeOnTheScreen();
    expect(screen.getByTestId('overview-layout-narrow')).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(false));
    expect(screen.queryByTestId('overview-attention-receiveLoop')).toBeNull();
    expect(screen.queryByTestId('overview-attention-empty')).toBeNull();
    expect(
      within(screen.getByTestId('overview-attention')).getByText(
        'Connect to refresh current attention items.'
      )
    ).toBeOnTheScreen();
    mockRefetching = true;
    await view.rerender(<OverviewRoute />);
    expect(screen.queryByTestId('overview-attention')).toBeNull();
  });

  it('never asks for or depicts a current queue without the permission that guards its source', async () => {
    mockWorkspace = buildSelectedWorkspace({
      role: WorkspaceRole.AGENT,
      permissions: AGENT_PERMISSIONS,
    });
    mockCapabilities.mockResolvedValue(
      buildCapabilities({
        permissions: [...AGENT_PERMISSIONS],
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(
      within(await screen.findByTestId('overview-attention')).getByText(
        'Channel setup checks are not available to your role.'
      )
    ).toBeOnTheScreen();
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(screen.queryByTestId('overview-attention-empty')).toBeNull();
  });

  it('removes the entire attention panel when the same visit is refused', async () => {
    mockReadiness.mockResolvedValue(
      buildHealth({ overall: 'attention', checks: buildChecks({ receiveLoop: 'attention' }) })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByTestId('overview-attention-receiveLoop');
    mockReadiness.mockRejectedValue(new ApiError(403, 'forbidden', 'synthetic'));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-overview'] });
    });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-attention')).toBeNull();
  });
});

describe('actual root/member/selection connection proof', () => {
  it('keeps actor-bound readiness unavailable before the actual route is mounted, with no GET fallback', async () => {
    mockStrictReadMounted = false;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('overview-attention')).getByText(
        'Current channel setup checks are unavailable until a member-bound read can be verified.'
      )
    ).toBeOnTheScreen();
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(screen.queryByTestId('overview-attention-empty')).toBeNull();
  });

  it.each(['selection', 'focus', 'connection', 'root'] as const)(
    'retires the current receipt and retained navigation in one batched %s ABA',
    async (kind) => {
      mockReadiness.mockResolvedValue(
        buildHealth({ overall: 'attention', checks: buildChecks({ receiveLoop: 'attention' }) })
      );
      await render(<OverviewRoute />, { wrapper: Wrapper });
      await screen.findByTestId('overview-attention-receiveLoop');
      const retained = retainPress(screen.getByRole('button', { name: 'Open Orders' }));
      mockPush.mockClear();
      let finish: (value: unknown) => void = () => undefined;
      mockCapabilities.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve;
        })
      );
      mockReadiness.mockResolvedValue(buildHealth());
      await act(async () => {
        switch (kind) {
          case 'selection':
            mockSelection.retire();
            mockCommitSelection();
            break;
          case 'focus': {
            mockBlur?.();
            const reopened = mockFocusCallback?.();
            mockBlur = typeof reopened === 'function' ? reopened : undefined;
            break;
          }
          case 'connection':
            onlineManager.setOnline(false);
            onlineManager.setOnline(true);
            break;
          case 'root':
            mockRefetching = true;
            proofFixture.notify();
            mockAtomListeners.forEach((listener) => listener());
            mockRefetching = false;
            proofFixture.notify();
            mockAtomListeners.forEach((listener) => listener());
            break;
        }
        retained();
      });
      expect(mockPush).not.toHaveBeenCalled();
      expect(screen.queryByTestId('overview-attention-receiveLoop')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open Orders' })).toBeNull();
      await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(2));
      await act(async () => finish(buildCapabilities()));
      expect(await screen.findByTestId('overview-attention-empty')).toBeOnTheScreen();
      expect(screen.queryByTestId('overview-attention-receiveLoop')).toBeNull();
      await fireEvent.press(screen.getByRole('button', { name: 'Open Orders' }));
      expect(mockPush).toHaveBeenCalledWith('/orders');
    }
  );

  it('rejects a replacement member on a fresh receipt of the same visit', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByTestId('overview-attention-empty');
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ memberId: '7f4d85a2-a20c-40ed-b0b9-97d629d05236' })
    );
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-attention')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Orders' })).toBeNull();
  });

  it('keeps a genuine late refusal latched through same-visit focus retirement', async () => {
    let reject: (error: Error) => void = () => undefined;
    mockReadiness.mockReturnValueOnce(
      new Promise((_resolve, refuse) => {
        reject = refuse;
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockReadiness).toHaveBeenCalledTimes(1));
    const attempt = mockReadiness.mock.calls[0]![1];
    const current = mockReadiness.mock.calls[0]![2] as (value: object) => boolean;
    await act(async () => {
      mockBlur?.();
      const reopened = mockFocusCallback?.();
      mockBlur = typeof reopened === 'function' ? reopened : undefined;
      expect(current(attempt)).toBe(false);
      reject(new ApiError(403, 'forbidden', 'synthetic late refusal'));
    });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-attention')).toBeNull();
  });
});

describe('responsive layout', () => {
  it('stacks a single column at narrow widths with the links right after the business', async () => {
    setWindowWidth(390);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-layout-narrow')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-layout-wide')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Orders' })).toBeOnTheScreen();
    await screen.findByLabelText('Channels: 2');
  });

  it('uses two columns from tablet width', async () => {
    setWindowWidth(768);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-layout-wide')).toBeOnTheScreen();
    await screen.findByLabelText('Channels: 2');
  });

  it('switches layout when the window is resized without losing what was read', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Channels: 2');
    await act(async () => setWindowWidth(400));
    expect(await screen.findByTestId('overview-layout-narrow')).toBeOnTheScreen();
    expect(screen.getByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
  });
});

describe('member without channel management', () => {
  beforeEach(() => {
    mockWorkspace = buildSelectedWorkspace({
      role: WorkspaceRole.AGENT,
      permissions: AGENT_PERMISSIONS,
    });
    mockCapabilities.mockResolvedValue(
      buildCapabilities({
        permissions: [...AGENT_PERMISSIONS],
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
  });

  it('never asks for readiness, says why, and links only to screens the role may open', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(screen.getByText(/shown to members who can manage channels/)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Open Orders' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Open Team' })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Open Business settings' })).toBeNull();
  });

  it('shows a plain message instead of dead links when no screen is permitted', async () => {
    mockWorkspace = buildSelectedWorkspace({ role: WorkspaceRole.AGENT, permissions: [] });
    mockCapabilities.mockResolvedValue(
      buildCapabilities({
        permissions: [],
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByText(/No screens are available/)).toBeOnTheScreen();
  });
});

describe('before the session and selection settle', () => {
  it('reads and shows nothing while the workspace selection is still loading, then reads once it settles', async () => {
    mockSelectionReady = false;
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-loading')).toBeOnTheScreen();
    expect(screen.queryByText('TEST-ONLY Saree House')).toBeNull();
    expect(mockCapabilities).not.toHaveBeenCalled();
    mockSelectionReady = true;
    await view.rerender(<OverviewRoute />);
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['pending', () => (mockPending = true)],
    ['refetching', () => (mockRefetching = true)],
    ['errored', () => (mockSessionError = new Error('offline'))],
    ['naming a different user', () => (mockSessionUserId = 'someone-else')],
  ])('reads and shows nothing while the session is %s', async (_label, unsettle) => {
    unsettle();
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-loading')).toBeOnTheScreen();
    expect(mockCapabilities).not.toHaveBeenCalled();
    expect(mockReadiness).not.toHaveBeenCalled();
    expect(screen.queryByText('TEST-ONLY Saree House')).toBeNull();
  });

  it('hides data that was on screen as soon as the session is being revalidated', async () => {
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Channels: 2');
    mockRefetching = true;
    await view.rerender(<OverviewRoute />);
    expect(screen.getByTestId('overview-loading')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
  });

  it('shows no overview without a signed-in user', async () => {
    mockUser = undefined;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.queryByTestId('overview-screen')).toBeNull();
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('offers the account and a clear notice when no business is selected', async () => {
    mockWorkspace = undefined;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByText('No business selected')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('keeps waiting rather than claiming no business while the selection has not settled', async () => {
    mockWorkspace = undefined;
    mockSelectionReady = false;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.queryByText('No business selected')).toBeNull();
  });
});

describe('failed reads', () => {
  it('withholds readiness until the member capability receipt recovers after a retry', async () => {
    mockCapabilities.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const retry = await screen.findByRole('button', {
      name: 'Try again: What is available now',
    });
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    expect(mockReadiness).not.toHaveBeenCalled();
    await fireEvent.press(retry);
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledTimes(2);
    expect(mockReadiness).toHaveBeenCalledTimes(1);
  });

  it('shows a retry for readiness while the rest stays usable, and a network failure is not a refusal', async () => {
    mockReadiness.mockRejectedValueOnce(new TypeError('Network request failed'));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const retry = await screen.findByRole('button', {
      name: 'Try again: Channel setup readiness',
    });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-refused')).toBeNull();
    await fireEvent.press(retry);
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
  });

  it('refreshes the workspace list at most once for a burst of refusals', async () => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockCapabilities.mockRejectedValue(new ApiError(403, 'forbidden', 'no'));
    mockReadiness.mockRejectedValue(new ApiError(403, 'forbidden', 'no'));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});

describe('refused and stale access', () => {
  it.each([401, 403, 404])(
    'closes the visit on a %s: no business data stays, the account stays reachable and access is refreshed',
    async (status) => {
      const invalidate = jest.spyOn(client, 'invalidateQueries');
      mockCapabilities.mockRejectedValue(new ApiError(status, 'refused', 'no'));
      await render(<OverviewRoute />, { wrapper: Wrapper });
      expect(await screen.findByText('Your access to this business changed')).toBeOnTheScreen();
      expect(screen.queryByText('TEST-ONLY Saree House')).toBeNull();
      expect(screen.queryByLabelText('Channels: 2')).toBeNull();
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
    }
  );

  it('replaces data already on screen when a later read is refused', async () => {
    let refuse: (error: Error) => void = () => undefined;
    mockReadiness.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    await act(async () => refuse(new ApiError(403, 'forbidden', 'no')));
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
  });

  it('treats capabilities that name different permissions than the selection as stale access', async () => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ permissions: [...AGENT_PERMISSIONS], canCreateProduct: false })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['workspaces'] });
  });

  it('does not treat the same permissions in a different order as stale', async () => {
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ permissions: [...buildSelectedWorkspace().permissions].reverse() })
    );
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(screen.queryByTestId('overview-refused')).toBeNull();
  });

  it('ignores a late answer for a business that is no longer selected', async () => {
    let resolveOld: (value: unknown) => void = () => undefined;
    mockCapabilities.mockReturnValueOnce(new Promise((resolve) => (resolveOld = resolve)));
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(1));
    mockWorkspace = buildSelectedWorkspace({
      id: OVERVIEW_OTHER_WORKSPACE_ID,
      name: 'TEST-ONLY Other Shop',
    });
    mockCapabilities.mockResolvedValue(
      buildCapabilities({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID, canAdjustStock: true })
    );
    mockReadiness.mockResolvedValue(buildHealth({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID }));
    await view.rerender(<OverviewRoute />);
    expect(await screen.findByLabelText('Adjust stock: Available')).toBeOnTheScreen();
    await act(async () => resolveOld(buildCapabilities({ canAdjustStock: false })));
    expect(screen.getByLabelText('Adjust stock: Available')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name: TEST-ONLY Other Shop')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenLastCalledWith(
      mockApiClient,
      OVERVIEW_OTHER_WORKSPACE_ID,
      expect.anything()
    );
  });

  it('starts a fresh visit for a new user, session or client so nothing carries over', async () => {
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Create orders: Available');
    mockSessionId = 'session-2';
    await view.rerender(<OverviewRoute />);
    await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(2));
    mockApiClient = { synthetic: 2 };
    await view.rerender(<OverviewRoute />);
    await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(3));
    expect(mockCapabilities).toHaveBeenLastCalledWith(
      mockApiClient,
      OVERVIEW_WORKSPACE_ID,
      expect.anything()
    );
    mockUser = { ...(mockUser as MockUser), id: 'user-2' };
    mockSessionUserId = 'user-2';
    await view.rerender(<OverviewRoute />);
    await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(4));
  });

  it('cancels a running read when the screen is left', async () => {
    let signal: AbortSignal | undefined;
    mockCapabilities.mockImplementation(
      (_client: unknown, _id: string, options: { signal: AbortSignal }) => {
        signal = options.signal;
        return new Promise(() => undefined);
      }
    );
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(signal).toBeDefined());
    await view.unmount();
    expect(signal?.aborted).toBe(true);
  });
});

describe('navigation and account', () => {
  it('opens only the existing routes it lists', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await screen.findByLabelText('Channels: 2');
    const expected: Record<string, string> = {
      'Unified Inbox': '/inbox',
      Orders: '/orders',
      Products: '/products',
      Inventory: '/inventory',
      Customers: '/customers',
      Team: '/members',
      'Business settings': '/business-settings',
    };
    for (const [name, href] of Object.entries(expected)) {
      await fireEvent.press(screen.getByRole('button', { name: `Open ${name}` }));
      expect(mockPush).toHaveBeenLastCalledWith(href);
    }
  });

  it('keeps the account settings link and hides user management from non-admins', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.getByText('TEST-ONLY Asha Seller')).toBeOnTheScreen();
    expect(screen.getByText('asha@example.test')).toBeOnTheScreen();
    expect(screen.getByText('Username asha_shop')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Account settings' }));
    expect(mockPush).toHaveBeenCalledWith('/account-settings');
    expect(screen.queryByRole('button', { name: 'Manage users' })).toBeNull();
    await screen.findByLabelText('Channels: 2');
  });

  it('shows user management only to a verified platform admin', async () => {
    mockUser = { ...(mockUser as MockUser), role: 'admin' };
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'Manage users' }));
    expect(mockPush).toHaveBeenCalledWith('/admin');
    mockUser = { ...(mockUser as MockUser), emailVerified: false };
    await view.rerender(<OverviewRoute />);
    expect(screen.queryByRole('button', { name: 'Manage users' })).toBeNull();
    await screen.findByLabelText('Channels: 2');
  });

  it('omits the username line when the account has none', async () => {
    mockUser = { ...(mockUser as MockUser), username: undefined };
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.queryByText(/^Username/)).toBeNull();
    await screen.findByLabelText('Channels: 2');
  });

  it('signs out and clears every cached read', async () => {
    mockSignOut.mockResolvedValue({ data: { success: true }, error: null });
    const clear = jest.spyOn(client, 'clear');
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(clear).toHaveBeenCalled());
    expect(
      screen.queryByText('Sign-out outcome is unknown. Check sign-out status before trying again.')
    ).toBeNull();
  });

  it.each([
    ['returns an error', () => mockSignOut.mockResolvedValue({ error: { message: 'x' } })],
    ['throws', () => mockSignOut.mockRejectedValue(new Error('offline'))],
  ])('keeps the person signed in and says so when sign out %s', async (_label, arrange) => {
    arrange();
    const clear = jest.spyOn(client, 'clear');
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Sign-out outcome is unknown. Check sign-out status before trying again.'
    );
    expect(clear).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Check sign-out status' })).toBeOnTheScreen();
    mockGetSession.mockResolvedValue({ data: null, error: null });
    await fireEvent.press(screen.getByRole('button', { name: 'Check sign-out status' }));
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockGetSession).toHaveBeenCalledTimes(1);
  });
  it('refuses a retained overview sign-out before React commits a changed actor', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const old = retainPress(screen.getByRole('button', { name: 'Sign out' }));
    mockSessionId = 'replacement-session';
    await act(async () => old());
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});

/** Keeps the click handler a rendered button holds now, so a test can call it after the screen has moved on. */
function retainPress(button: TestInstance): () => void {
  const onClick = button.props.onClick as (event: object) => void;
  return () =>
    onClick({ stopPropagation: () => undefined, preventDefault: () => undefined, nativeEvent: {} });
}

const CHECK_LABEL = 'Webhook verify token: Passed';
const OFFLINE_NOTICE = 'You are offline. Nothing is shown here until you are back online.';

describe('private freshness', () => {
  it('hides every earlier answer the moment the device goes offline, purges it, and reads fresh when back online', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText(CHECK_LABEL)).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(false));
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(screen.queryByLabelText(CHECK_LABEL)).toBeNull();
    expect(screen.queryByLabelText('Currency: INR')).toBeNull();
    expect(screen.getAllByText(OFFLINE_NOTICE)).toHaveLength(2);
    expect(client.getQueryCache().findAll({ queryKey: ['workspace-overview'] })).toHaveLength(0);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['inactive-query', 'overview-readiness'] });
    });
    expect(mockReadiness).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledTimes(2);
    expect(mockReadiness).toHaveBeenCalledTimes(2);
  });

  it('removes private readiness scope keys during a same-session refresh and reopens with fresh proof', async () => {
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText(CHECK_LABEL)).toBeOnTheScreen();
    expect(client.getQueryCache().findAll({ queryKey: ['workspace-overview'] })).toHaveLength(1);
    mockRefetching = true;
    await view.rerender(<OverviewRoute />);
    expect(screen.queryByLabelText(CHECK_LABEL)).toBeNull();
    expect(client.getQueryCache().findAll({ queryKey: ['workspace-overview'] })).toHaveLength(0);
    await act(async () => {
      await client.refetchQueries({ queryKey: ['inactive-query', 'overview-readiness'] });
    });
    expect(mockReadiness).toHaveBeenCalledTimes(1);
    mockRefetching = false;
    await view.rerender(<OverviewRoute />);
    expect(await screen.findByLabelText(CHECK_LABEL)).toBeOnTheScreen();
    expect(mockReadiness).toHaveBeenCalledTimes(2);
  });

  it('reads nothing while offline from the start and shows only the notice, then reads once online', async () => {
    onlineManager.setOnline(false);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findAllByText(OFFLINE_NOTICE)).toHaveLength(2);
    expect(mockCapabilities).not.toHaveBeenCalled();
    expect(mockReadiness).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
  });

  it('withholds business facts and links while retaining the account while offline', async () => {
    onlineManager.setOnline(false);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.queryByLabelText('Name: TEST-ONLY Saree House')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open Orders' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Account settings' })).toBeOnTheScreen();
  });

  it('shows a failed refetch as an error even though the cache still holds the earlier success', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText(CHECK_LABEL)).toBeOnTheScreen();
    mockCapabilities.mockRejectedValue(new ApiError(500, 'internal_error', 'boom'));
    mockReadiness.mockRejectedValue(new ApiError(500, 'internal_error', 'boom'));
    await act(async () => {
      await client.refetchQueries({
        predicate: (query) =>
          ['workspace-overview', 'workspace-write-capabilities'].includes(
            String(query.queryKey[0])
          ),
      });
    });
    expect(
      await screen.findByRole('button', { name: 'Try again: What is available now' })
    ).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Try again: Channel setup readiness' })).toBeNull();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(screen.queryByLabelText(CHECK_LABEL)).toBeNull();
  });

  it('retires readiness after a capability refresh even if the receipt has the same reference', async () => {
    const receipt = buildCapabilities();
    mockCapabilities.mockResolvedValue(receipt);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
    let finish: (value: unknown) => void = () => undefined;
    mockReadiness.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['workspace-write-capabilities'] });
    });
    await waitFor(() => expect(mockReadiness).toHaveBeenCalledTimes(2));
    expect(screen.queryByLabelText('Channels: 2')).toBeNull();
    await act(async () => finish(buildHealth()));
    expect(await screen.findByLabelText('Channels: 2')).toBeOnTheScreen();
  });

  it('hides the earlier answer while a refetch is running and shows the new one when it settles', async () => {
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(await screen.findByLabelText(CHECK_LABEL)).toBeOnTheScreen();
    let finish: (value: unknown) => void = () => undefined;
    mockCapabilities.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    await act(async () => {
      void client.refetchQueries({ queryKey: ['workspace-write-capabilities'] });
    });
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    await act(async () => finish(buildCapabilities({ canCreateOrder: false })));
    expect(await screen.findByLabelText('Create orders: Not available')).toBeOnTheScreen();
  });

  it.each([
    [
      'permissions that differ from the selection',
      () =>
        mockCapabilities.mockResolvedValue(
          buildCapabilities({ permissions: [...AGENT_PERMISSIONS], canCreateProduct: false })
        ),
    ],
    [
      'a capabilities answer for another business',
      () =>
        mockCapabilities.mockResolvedValue(
          buildCapabilities({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID })
        ),
    ],
    [
      'a readiness answer for another business',
      () =>
        mockReadiness.mockResolvedValue(buildHealth({ workspaceId: OVERVIEW_OTHER_WORKSPACE_ID })),
    ],
  ])('never draws %s and refreshes access once', async (_label, arrange) => {
    arrange();
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Create orders: Available')).toBeNull();
    expect(screen.queryByLabelText(CHECK_LABEL)).toBeNull();
    expect(screen.queryByLabelText('Currency: INR')).toBeNull();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeOnTheScreen();
  });

  it('latches a late refusal from a retired attempt of the same session, even after going offline and back', async () => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    let refuse: (error: Error) => void = () => undefined;
    mockReadiness.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(false));
    await act(async () => refuse(new ApiError(403, 'forbidden', 'no')));
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByTestId('overview-refused')).toBeOnTheScreen();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(mockCapabilities).toHaveBeenCalledTimes(1);
    expect(mockReadiness).toHaveBeenCalledTimes(1);
  });

  it("does not let a late refusal from a previous session close the new session's visit", async () => {
    const invalidate = jest.spyOn(client, 'invalidateQueries');
    let refuseOld: (error: Error) => void = () => undefined;
    mockCapabilities.mockReturnValueOnce(new Promise((_resolve, reject) => (refuseOld = reject)));
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    await waitFor(() => expect(mockCapabilities).toHaveBeenCalledTimes(1));
    mockSessionId = 'session-2';
    await view.rerender(<OverviewRoute />);
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    await act(async () => refuseOld(new ApiError(403, 'forbidden', 'no')));
    expect(screen.queryByTestId('overview-refused')).toBeNull();
    expect(screen.getByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('does nothing when a retry button from a previous session is pressed after a new session began', async () => {
    mockCapabilities.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    const view = await render(<OverviewRoute />, { wrapper: Wrapper });
    const retained = retainPress(
      await screen.findByRole('button', { name: 'Try again: What is available now' })
    );
    mockSessionId = 'session-2';
    await view.rerender(<OverviewRoute />);
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    mockCapabilities.mockClear();
    await act(async () => retained());
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does nothing when a retained retry is pressed offline, and the current retry still works once online', async () => {
    mockCapabilities.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const retained = retainPress(
      await screen.findByRole('button', { name: 'Try again: What is available now' })
    );
    await act(async () => onlineManager.setOnline(false));
    mockCapabilities.mockClear();
    await act(async () => retained());
    expect(mockCapabilities).not.toHaveBeenCalled();
    await act(async () => onlineManager.setOnline(true));
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
  });

  it('sends exactly one request for a current retry, and none for the same retry pressed again after it recovered', async () => {
    mockCapabilities.mockRejectedValueOnce(new ApiError(500, 'internal_error', 'boom'));
    await render(<OverviewRoute />, { wrapper: Wrapper });
    const retry = await screen.findByRole('button', { name: 'Try again: What is available now' });
    const retained = retainPress(retry);
    await act(async () => retained());
    expect(await screen.findByLabelText('Create orders: Available')).toBeOnTheScreen();
    expect(mockCapabilities).toHaveBeenCalledTimes(2);
    await act(async () => retained());
    expect(mockCapabilities).toHaveBeenCalledTimes(2);
  });

  it('keeps sign out working with the current session while offline', async () => {
    onlineManager.setOnline(false);
    mockSignOut.mockResolvedValue({ data: { success: true }, error: null });
    const clear = jest.spyOn(client, 'clear');
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(clear).toHaveBeenCalled());
  });
});

describe('native proof unavailable', () => {
  it('has no proof of native connectivity recorded', () => {
    expect(OVERVIEW_NATIVE_CONNECTIVITY_PROVEN).toBe(false);
  });

  it.each(['ios', 'android'] as const)(
    'on %s requests and draws nothing private, and keeps the account with sign out',
    async (os) => {
      platformOs.restore();
      mockAtomListeners.clear();
      platformOs = jest.replaceProperty(Platform, 'OS', os);
      mockSignOut.mockResolvedValue({ data: { success: true }, error: null });
      const clear = jest.spyOn(client, 'clear');
      await render(<OverviewRoute />, { wrapper: Wrapper });
      expect(await screen.findByTestId('overview-native-unavailable')).toBeOnTheScreen();
      expect(screen.getByText(/not available on this device yet/)).toBeOnTheScreen();
      expect(mockCapabilities).not.toHaveBeenCalled();
      expect(mockReadiness).not.toHaveBeenCalled();
      expect(screen.queryByTestId('overview-workspace')).toBeNull();
      expect(screen.queryByTestId('overview-capabilities')).toBeNull();
      expect(screen.queryByTestId('overview-readiness')).toBeNull();
      expect(screen.queryByTestId('overview-shortcuts')).toBeNull();
      expect(screen.queryByText('TEST-ONLY Saree House')).toBeNull();
      expect(screen.getByText('TEST-ONLY Asha Seller')).toBeOnTheScreen();
      await fireEvent.press(screen.getByRole('button', { name: 'Account settings' }));
      expect(mockPush).toHaveBeenCalledWith('/account-settings');
      await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(clear).toHaveBeenCalled());
      expect(mockCapabilities).not.toHaveBeenCalled();
    }
  );

  it('on a device shows the account even with no business selected, still reading nothing', async () => {
    platformOs.restore();
    mockAtomListeners.clear();
    platformOs = jest.replaceProperty(Platform, 'OS', 'ios');
    mockWorkspace = undefined;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(await screen.findByTestId('overview-native-unavailable')).toBeOnTheScreen();
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('on a device offers no account until the session is settled', async () => {
    platformOs.restore();
    mockAtomListeners.clear();
    platformOs = jest.replaceProperty(Platform, 'OS', 'ios');
    mockRefetching = true;
    await render(<OverviewRoute />, { wrapper: Wrapper });
    expect(screen.queryByTestId('overview-native-unavailable')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(mockCapabilities).not.toHaveBeenCalled();
  });

  it('does not read anything even when the network state says online and the shell is ready', async () => {
    platformOs.restore();
    mockAtomListeners.clear();
    platformOs = jest.replaceProperty(Platform, 'OS', 'ios');
    onlineManager.setOnline(true);
    await render(<OverviewRoute />, { wrapper: Wrapper });
    await act(async () => onlineManager.setOnline(false));
    await act(async () => onlineManager.setOnline(true));
    expect(mockCapabilities).not.toHaveBeenCalled();
    expect(mockReadiness).not.toHaveBeenCalled();
  });
});
