// The Settings landing screen on its own: the session and workspace context are stood in for, and the router only records pushes.
// Jest does not compute layout classes, so this proves states, names, roles and navigation targets, not the layout itself.
import {
  WorkspaceRole,
  permissionsForRole,
  workspaceWriteCapabilitiesSchema,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useLayoutEffect, type PropsWithChildren } from 'react';

import { SETTINGS_LANDING_STRINGS as STRINGS } from '@/settings/settingsLanding/constants';
import { SettingsLandingScreen } from '@/settings/settingsLanding/settingsLandingScreen';
import type { SettingsLandingActorProof } from '@/settings/settingsLanding/types';

// Records every render's press handler per row, so a test can fire a callback an older render or an earlier visit retained.
const mockHandlers: Record<string, (() => unknown)[]> = {};
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    ListRow: (props: { testID: string; onPress: () => unknown }) => {
      (mockHandlers[props.testID] ??= []).push(props.onPress);
      return createElement(actual.ListRow, props);
    },
  };
});

const mockPush = jest.fn();
let mockFocus: () => void = () => undefined;
let mockBlur: () => void = () => undefined;
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(() => {
      mockFocus = () => {
        const cleanup = effect();
        mockBlur = typeof cleanup === 'function' ? cleanup : () => undefined;
      };
      mockFocus();
      return () => mockBlur();
    }, [effect]),
}));
let mockClient: object;
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockClient,
}));
const MEMBER_A = '00000000-0000-4000-8000-000000000041';
const MEMBER_B = '00000000-0000-4000-8000-000000000042';
let mockMemberId: string;
let mockProofCurrent: boolean;
let mockProofAvailable: boolean;
let mockQueryClient: QueryClient;

type MockSession = {
  data: { user: { id: string }; session: { id: string; userId: string } } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
};
let mockSession: MockSession;
jest.mock('@/lib/authClient', () => ({ authClient: { useSession: () => mockSession } }));

let mockContext: {
  selectedWorkspace: WorkspaceListItem | undefined;
  isSelectionReady: boolean;
};
jest.mock('@/shell/workspaceContext', () => ({ useWorkspaceContext: () => mockContext }));

/** Builds a synthetic business for a role, with exactly the permissions that role holds. */
function workspaceFor(role: WorkspaceRole, name = 'Acme'): WorkspaceListItem {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name,
    timezone: 'Asia/Kolkata',
    role,
    permissions: permissionsForRole(role),
  };
}

/** A coherent, settled session; options break one property at a time. */
function settledSession(overrides: Partial<MockSession> = {}): MockSession {
  return {
    data: { user: { id: 'user-1' }, session: { id: 'session-1', userId: 'user-1' } },
    isPending: false,
    isRefetching: false,
    error: null,
    ...overrides,
  };
}

/** Gives the screen the theme provider it has in the app. */
function Providers({ children }: PropsWithChildren) {
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={mockQueryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Strict, synthetic canonical snapshot injected by the test host; the landing itself reads nothing. */
function landing() {
  const workspace = mockContext.selectedWorkspace;
  const parsed = workspaceWriteCapabilitiesSchema.safeParse(
    workspace && mockProofAvailable
      ? {
          workspaceId: workspace.id,
          memberId: mockMemberId,
          currency: 'INR',
          permissions: workspace.permissions,
          canCreateOrder: false,
          canCreateProduct: false,
          canAdjustStock: false,
        }
      : null
  );
  const capability = parsed.success ? parsed.data : null;
  const actorProof: SettingsLandingActorProof = {
    capability,
    isCurrent: (proof) =>
      mockProofCurrent &&
      mockProofAvailable &&
      proof !== null &&
      proof === capability &&
      proof.memberId === mockMemberId &&
      proof.workspaceId === mockContext.selectedWorkspace?.id,
  };
  return <SettingsLandingScreen actorProof={actorProof} />;
}

/** Renders the landing under the current mocks. */
async function renderLanding() {
  return await render(landing(), { wrapper: Providers });
}

const PURCHASE_WORDING = /upgrade|buy|subscribe|checkout|purchase|pay now|choose (a )?plan/i;

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockHandlers)) delete mockHandlers[key];
  mockSession = settledSession();
  mockClient = {};
  mockQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockMemberId = MEMBER_A;
  mockProofCurrent = true;
  mockProofAvailable = true;
  mockContext = { selectedWorkspace: workspaceFor(WorkspaceRole.OWNER), isSelectionReady: true };
});

afterEach(() => {
  // The synthetic cache-notification fixture owns a real QueryClient GC timer.
  mockQueryClient.clear();
});

describe('SettingsLandingScreen states', () => {
  it.each([
    ['a pending session', { isPending: true }],
    ['a refetching session', { isRefetching: true }],
  ])('shows only a loading status for %s', async (_name, change) => {
    mockSession = settledSession(change);
    await renderLanding();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(STRINGS.title)).toBeNull();
  });

  it('shows only a loading status while the business selection is not settled', async () => {
    mockContext = { selectedWorkspace: undefined, isSelectionReady: false };
    await renderLanding();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['a session error', settledSession({ error: new Error('TEST-ONLY') })],
    [
      'a session that belongs to another user',
      settledSession({ data: { user: { id: 'user-1' }, session: { id: 's', userId: 'user-2' } } }),
    ],
    ['no session', settledSession({ data: null })],
  ])('refuses with no links and no plan for %s', async (_name, session) => {
    mockSession = session;
    await renderLanding();
    expect(screen.getByText(STRINGS.sessionProblemTitle)).toBeOnTheScreen();
    expect(screen.getByText(STRINGS.sessionProblemDescription)).toBeOnTheScreen();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
  });

  it('offers only the personal account when no business is selected', async () => {
    mockContext = { selectedWorkspace: undefined, isSelectionReady: true };
    await renderLanding();
    expect(screen.getByRole('header', { name: STRINGS.noBusinessTitle })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Account,/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Team/ })).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /^Account,/ }));
    expect(mockPush).toHaveBeenCalledWith('/account-settings');
  });

  it('removes every link at once when the session starts refetching', async () => {
    const view = await renderLanding();
    expect(screen.getAllByRole('button')).toHaveLength(4);
    mockSession = settledSession({ isRefetching: true });
    await view.rerender(landing());
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('progressbar')).toBeOnTheScreen();
  });

  it('drops the Business settings link when the permission is revoked on a later render', async () => {
    const view = await renderLanding();
    expect(screen.getByRole('button', { name: /^Business settings/ })).toBeOnTheScreen();
    mockContext = {
      selectedWorkspace: { ...workspaceFor(WorkspaceRole.OWNER), permissions: ['members.view'] },
      isSelectionReady: true,
    };
    await view.rerender(landing());
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    expect(screen.getByText(STRINGS.hiddenNotice)).toBeOnTheScreen();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
  });
});

describe('SettingsLandingScreen entries', () => {
  it('names the business and lists every existing section for an owner, each opening its own route', async () => {
    const view = await renderLanding();
    expect(screen.getByRole('header', { name: STRINGS.title })).toBeOnTheScreen();
    expect(screen.getByText(STRINGS.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(screen.queryByText(STRINGS.hiddenNotice)).toBeNull();

    const expectations: [RegExp, string][] = [
      [/^Business settings,/, '/business-settings'],
      [/^Team,/, '/members'],
      [/^Channels,/, '/channels'],
      [/^Account,/, '/account-settings'],
    ];
    for (const [name, href] of expectations) {
      await fireEvent.press(screen.getByRole('button', { name }));
      expect(mockPush).toHaveBeenLastCalledWith(href);
      await view.rerender(landing());
    }
    expect(mockPush).toHaveBeenCalledTimes(4);
  });

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'hides Business settings from the %s role and says some settings are not available',
    async (role) => {
      mockContext = { selectedWorkspace: workspaceFor(role), isSelectionReady: true };
      await renderLanding();
      expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
      expect(screen.getByRole('button', { name: /^Team,/ })).toBeOnTheScreen();
      expect(screen.getByRole('button', { name: /^Account,/ })).toBeOnTheScreen();
      expect(screen.getByText(STRINGS.hiddenNotice)).toBeOnTheScreen();
    }
  );

  it('gives each row an accessible name that joins its title and description', async () => {
    await renderLanding();
    const list = screen.getByTestId('settings-entries');
    expect(list.props.accessibilityLabel).toBe(STRINGS.entriesLabel);
    for (const button of within(list).getAllByRole('button')) {
      expect(String(button.props.accessibilityLabel)).toMatch(/^[^,]+, .+/);
    }
  });
});

describe('SettingsLandingScreen plan comparison', () => {
  it('shows every plan as information only for a caller with plan.view', async () => {
    await renderLanding();
    const plans = screen.getByTestId('plan-comparison');
    expect(within(plans).getByRole('header', { name: STRINGS.planSectionTitle })).toBeOnTheScreen();
    expect(within(plans).getByText(STRINGS.planInfoOnly)).toBeOnTheScreen();
    for (const name of ['Basic', 'Growth', 'Pro']) {
      expect(within(plans).getByRole('header', { name })).toBeOnTheScreen();
    }
    expect(within(plans).getAllByText(/^INR: /)).toHaveLength(3);
    expect(within(plans).getAllByText(/^USD: /)).toHaveLength(3);
    expect(within(plans).getAllByText(STRINGS.proposedBadge).length).toBeGreaterThan(0);
  });

  it('has no control, radio, link or purchase wording, and does not name a current plan', async () => {
    await renderLanding();
    const plans = screen.getByTestId('plan-comparison');
    expect(within(plans).queryByRole('button')).toBeNull();
    expect(within(plans).queryByRole('radio')).toBeNull();
    expect(within(plans).queryByRole('radiogroup')).toBeNull();
    expect(within(plans).queryByRole('link')).toBeNull();
    expect(within(plans).queryByText(/current plan:|your plan:|selected/i)).toBeNull();
    expect(within(plans).queryByText(PURCHASE_WORDING)).toBeNull();
    expect(within(plans).queryByLabelText(PURCHASE_WORDING)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('is shown to every role that holds plan.view, including an agent', async () => {
    mockContext = {
      selectedWorkspace: workspaceFor(WorkspaceRole.AGENT),
      isSelectionReady: true,
    };
    await renderLanding();
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
  });

  it('is absent without plan.view even when plan.purchase is held', async () => {
    mockContext = {
      selectedWorkspace: {
        ...workspaceFor(WorkspaceRole.OWNER),
        permissions: ['workspace.settings', 'plan.purchase'],
      },
      isSelectionReady: true,
    };
    await renderLanding();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(screen.queryByText(STRINGS.planSectionTitle)).toBeNull();
  });
});

/** The handler the most recent render gave a row, or the first one ever given when `first` is set. */
const handlerOf = (
  entry: 'business' | 'team' | 'account',
  which: 'first' | 'latest' = 'latest'
) => {
  const list = mockHandlers[`settings-entry-${entry}`] ?? [];
  const handler = which === 'first' ? list[0] : list.at(-1);
  if (!handler) throw new Error(`No handler was rendered for ${entry}`);
  return handler;
};

/** A session for another user or session id, on the same business. */
const otherSession = (userId: string, sessionId: string) =>
  settledSession({ data: { user: { id: userId }, session: { id: sessionId, userId } } });

describe('SettingsLandingScreen retained press callbacks', () => {
  it('refuses earlier same-scope render and accepts only the current one', async () => {
    const view = await renderLanding();
    const early = handlerOf('business');
    await view.rerender(landing());
    early();
    handlerOf('team')();
    expect(mockPush.mock.calls).toEqual([['/members']]);
  });

  it.each([
    ['sign-out', () => settledSession({ data: null })],
    ['a refetching session', () => settledSession({ isRefetching: true })],
    ['a pending session', () => settledSession({ isPending: true })],
    ['a session error', () => settledSession({ error: new Error('TEST-ONLY') })],
    [
      'a session of another user',
      () =>
        settledSession({
          data: { user: { id: 'user-1' }, session: { id: 's', userId: 'user-9' } },
        }),
    ],
    ['a blank user id', () => otherSession('  ', 'session-1')],
  ])('refuses a callback kept from before %s', async (_name, nextSession) => {
    const view = await renderLanding();
    const business = handlerOf('business');
    const account = handlerOf('account');
    mockSession = nextSession();
    await view.rerender(landing());
    business();
    account();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('refuses callbacks from the first visit when the same session and business return (A, away, A)', async () => {
    const view = await renderLanding();
    const firstBusiness = handlerOf('business', 'first');
    const firstAccount = handlerOf('account', 'first');

    mockSession = settledSession({ isRefetching: true });
    await view.rerender(landing());
    mockSession = settledSession();
    await view.rerender(landing());

    firstBusiness();
    firstAccount();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('business')();
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(mockPush).toHaveBeenCalledWith('/business-settings');
  });

  it('refuses callbacks from user A after user B and back to A on the same business', async () => {
    const view = await renderLanding();
    const forA = handlerOf('team', 'first');

    mockSession = otherSession('user-2', 'session-2');
    await view.rerender(landing());
    forA();
    expect(mockPush).not.toHaveBeenCalled();

    mockSession = settledSession();
    await view.rerender(landing());
    forA();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('team')();
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('refuses callbacks from before a rotated session id and before a different business', async () => {
    const view = await renderLanding();
    const beforeRotation = handlerOf('team');

    mockSession = otherSession('user-1', 'session-2');
    await view.rerender(landing());
    beforeRotation();
    const afterRotation = handlerOf('team');

    mockContext = {
      selectedWorkspace: {
        ...workspaceFor(WorkspaceRole.OWNER),
        id: '00000000-0000-4000-8000-000000000002',
      },
      isSelectionReady: true,
    };
    await view.rerender(landing());
    afterRotation();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('team')();
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it('shows only Account with no canonical member proof, or when capability grants do not match', async () => {
    const view = await render(<SettingsLandingScreen />, { wrapper: Providers });
    expect(screen.getByText(STRINGS.workspaceUnconfirmedTitle)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Account,/ })).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    const capability = workspaceWriteCapabilitiesSchema.parse({
      workspaceId: mockContext.selectedWorkspace!.id,
      memberId: MEMBER_A,
      currency: 'INR',
      permissions: ['members.view'],
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
    await view.rerender(
      <SettingsLandingScreen actorProof={{ capability, isCurrent: () => true }} />
    );
    expect(screen.queryByRole('button', { name: /^Team/ })).toBeNull();
    expect(screen.queryByText(STRINGS.subtitleFor('Acme'))).toBeNull();
  });

  it('never renders a structurally matching cached proof if its current controller refuses it', async () => {
    mockProofCurrent = false;
    const view = await renderLanding();
    expect(screen.getByText(STRINGS.workspaceUnconfirmedTitle)).toBeOnTheScreen();
    expect(screen.queryByText(STRINGS.subtitleFor('Acme'))).toBeNull();
    expect(screen.queryByRole('button', { name: /^Team/ })).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    mockProofCurrent = true;
    await view.rerender(landing());
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
    mockProofCurrent = false;
    await view.rerender(landing());
    expect(screen.queryByText(STRINGS.subtitleFor('Acme'))).toBeNull();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(screen.getByRole('button', { name: /^Account,/ })).toBeOnTheScreen();
  });

  it('hides content on a canonical cache notification before a new parent render', async () => {
    await renderLanding();
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
    await act(async () => {
      mockProofCurrent = false;
      mockQueryClient.setQueryData(['synthetic-capability-notification'], true);
    });
    expect(screen.queryByText(STRINGS.subtitleFor('Acme'))).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Team/ })).toBeNull();
  });

  it('recovers after the authoritative parent registration commits, without requesting anything', async () => {
    mockProofCurrent = false;
    function Parent() {
      useLayoutEffect(() => {
        mockProofCurrent = true;
      }, []);
      return landing();
    }
    await render(<Parent />, { wrapper: Providers });
    expect(await screen.findByTestId('plan-comparison')).toBeOnTheScreen();
  });

  it('refuses member A retained callbacks on same-session A-B-A and accepts the new proof', async () => {
    const view = await renderLanding();
    const oldBusiness = handlerOf('business');
    const oldTeam = handlerOf('team');
    mockMemberId = MEMBER_B;
    await view.rerender(landing());
    oldBusiness();
    mockMemberId = MEMBER_A;
    await view.rerender(landing());
    oldBusiness();
    oldTeam();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('business')();
    expect(mockPush).toHaveBeenCalledWith('/business-settings');
  });

  it('refuses retained business/team navigation when the canonical proof retires before render', async () => {
    await renderLanding();
    const business = handlerOf('business');
    const team = handlerOf('team');
    mockProofCurrent = false;
    business();
    team();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('account')();
    expect(mockPush).toHaveBeenCalledWith('/account-settings');
  });

  it('retires callbacks on actual client A-B-A replacement and consumes a same-tick press', async () => {
    const view = await renderLanding();
    const firstClient = mockClient;
    const first = handlerOf('team');
    mockClient = {};
    await view.rerender(landing());
    first();
    mockClient = firstClient;
    await view.rerender(landing());
    first();
    expect(mockPush).not.toHaveBeenCalled();
    const next = handlerOf('team');
    next();
    handlerOf('account')();
    expect(mockPush.mock.calls).toEqual([['/members']]);
  });

  it('refuses every callback from a render before a permission was revoked, and offers only what is left', async () => {
    const view = await renderLanding();
    const business = handlerOf('business');
    const team = handlerOf('team');
    const account = handlerOf('account');

    mockContext = {
      selectedWorkspace: { ...workspaceFor(WorkspaceRole.OWNER), permissions: ['members.view'] },
      isSelectionReady: true,
    };
    await view.rerender(landing());
    business();
    team();
    account();
    expect(mockPush).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    handlerOf('team')();
    expect(mockPush).toHaveBeenCalledWith('/members');
  });

  it('refuses a retained callback while a stacked route blurs this screen and after return', async () => {
    await renderLanding();
    const old = handlerOf('team');
    await act(async () => mockBlur());
    old();
    expect(mockPush).not.toHaveBeenCalled();
    await act(async () => mockFocus());
    old();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('team')();
    expect(mockPush).toHaveBeenCalledWith('/members');
  });

  it('drops business and plan content through a missing-proof gap and retires the old member callbacks', async () => {
    const view = await renderLanding();
    const old = handlerOf('business');
    mockProofAvailable = false;
    await view.rerender(landing());
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    old();
    mockProofAvailable = true;
    await view.rerender(landing());
    old();
    expect(mockPush).not.toHaveBeenCalled();
    handlerOf('business')();
    expect(mockPush).toHaveBeenCalledWith('/business-settings');
  });

  it('refuses a callback after the screen unmounts', async () => {
    const view = await renderLanding();
    const business = handlerOf('business');
    await view.unmount();
    business();
    expect(mockPush).not.toHaveBeenCalled();
  });

  describe('with no business selected', () => {
    beforeEach(() => {
      mockContext = { selectedWorkspace: undefined, isSelectionReady: true };
    });

    it('navigates to the account for the current render', async () => {
      await renderLanding();
      handlerOf('account')();
      expect(mockPush).toHaveBeenCalledWith('/account-settings');
    });

    it.each([
      ['sign-out', () => undefined, () => settledSession({ data: null })],
      ['a refetching session', () => undefined, () => settledSession({ isRefetching: true })],
      [
        'a business becoming selected',
        () => {
          mockContext = {
            selectedWorkspace: workspaceFor(WorkspaceRole.OWNER),
            isSelectionReady: true,
          };
        },
        () => settledSession(),
      ],
      ['another user', () => undefined, () => otherSession('user-2', 'session-2')],
    ])('refuses the old account callback after %s', async (_name, changeContext, nextSession) => {
      const view = await renderLanding();
      const oldAccount = handlerOf('account');
      changeContext();
      mockSession = nextSession();
      await view.rerender(landing());
      oldAccount();
      expect(mockPush).not.toHaveBeenCalled();
    });

    it('refuses the old account callback after unmount', async () => {
      const view = await renderLanding();
      const oldAccount = handlerOf('account');
      await view.unmount();
      oldAccount();
      expect(mockPush).not.toHaveBeenCalled();
    });
  });

  it('treats a blank business id as no business and offers only the account', async () => {
    mockContext = {
      selectedWorkspace: { ...workspaceFor(WorkspaceRole.OWNER), id: '  ' },
      isSelectionReady: true,
    };
    await renderLanding();
    expect(screen.getByText(STRINGS.noBusinessTitle)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Business settings/ })).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
  });
});
