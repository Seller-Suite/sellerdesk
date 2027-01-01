// Route acceptance for the Settings landing as one signed-in session. It mounts the actual route entry points (/settings, Business
// settings, Team and Account) inside the real workspace provider and talks to a typed synthetic transport: the real Hono RPC client over
// an in-process fake fetch whose bodies are validated by the shared contract schemas. Only the Better Auth session and the Expo Router
// navigator are stood in for. No network, provider, email or live account, team or settings data is used, and the journey sends no write.
// The layout classes (sm:/lg:) are not computed by Jest, so the wide and narrow runs prove that content, roles and accessibility props do
// not depend on the width, not that the layout is right. It is not a screen reader, a browser or a device run.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  memberManagementResponseSchema,
  permissionsForRole,
  workspaceWriteCapabilitiesSchema,
  WorkspaceRole,
  type Permission,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Platform, Pressable, Text } from 'react-native';

import AccountSettingsRoute from '@/app/(workspace)/account-settings';
import BusinessSettingsRoute from '@/app/(workspace)/business-settings';
import MembersRoute from '@/app/(workspace)/members';
import SettingsRoute from '@/app/(workspace)/settings';
import { BUSINESS_SETTINGS_STRINGS as SETTINGS_COPY } from '@/settings/constants';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { SETTINGS_LANDING_STRINGS as LANDING_COPY } from '@/settings/settingsLanding/constants';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { MEMBERS_COPY } from '@/workspaceMembers/constants';

import { installFakeBrowser } from '../../utils/fakeBrowser';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';

// Records every render's press handler per landing row, so a test can fire a callback an older render or an earlier visit retained.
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

// The router stand-in records each push and hands it to the test host, which mounts the matching real route.
let mockNavigate: (href: string) => void = () => undefined;
const mockNavigation = { isFocused: () => true, addListener: () => () => undefined };
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
  useRouter: () => ({
    push: (href: string) => mockNavigate(href),
    navigate: jest.fn(),
    replace: jest.fn(),
  }),
}));

type TestSession = {
  data: {
    user: { id: string; name: string; email: string; emailVerified: boolean };
    session: { id: string; userId: string };
  };
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
  refetch: jest.Mock;
};
let mockSession: TestSession;
const mockAtomListeners = new Set<() => void>();

// The auth client wraps the ESM-only Better Auth SDK, which Jest does not transform; every call on it is a recorded stand-in.
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockSession,
          listen: (notify: () => void) => {
            mockAtomListeners.add(notify);
            return () => mockAtomListeners.delete(notify);
          },
        },
      },
    },
    signOut: jest.fn(),
    emailOtp: {
      sendVerificationOtp: jest.fn(),
      verifyEmail: jest.fn(),
      requestEmailChange: jest.fn(),
      confirmEmailChange: jest.fn(),
    },
  },
}));
// eslint-disable-next-line import/first
import { authClient } from '@/lib/authClient';

/** Builds a valid v4 UUID from a small number so fixtures stay readable and contract-valid. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const ACME = uuid(1);
const GLOBEX = uuid(2);
const AGENT_PERMISSIONS = permissionsForRole(WorkspaceRole.AGENT);

/** Acme gives this synthetic person the role under test; Globex always makes them an agent. */
function buildWorkspaces(
  acmeRole: WorkspaceRole,
  acmePermissions: readonly Permission[] = permissionsForRole(acmeRole)
): readonly WorkspaceListItem[] {
  return [
    {
      id: ACME,
      name: 'Acme',
      timezone: 'Asia/Kolkata',
      role: acmeRole,
      permissions: [...acmePermissions],
    },
    {
      id: GLOBEX,
      name: 'Globex',
      timezone: 'Asia/Kolkata',
      role: WorkspaceRole.AGENT,
      permissions: AGENT_PERMISSIONS,
    },
  ];
}

/** A coherent, settled session for a synthetic user; options break one property at a time. */
function buildSession(
  options: { sessionUserId?: string; isRefetching?: boolean; error?: unknown } = {}
): TestSession {
  return {
    data: {
      user: { id: 'user-1', name: 'Asha Rao', email: 'current@example.com', emailVerified: true },
      session: { id: 'session-1', userId: options.sessionUserId ?? 'user-1' },
    },
    isPending: false,
    isRefetching: options.isRefetching ?? false,
    error: options.error ?? null,
    refetch: jest.fn().mockResolvedValue(undefined),
  };
}

/** The synthetic server: one Acme settings row, a roster per workspace, and a log of every request. Writes are refused and logged. */
function createServer() {
  const unexpected: string[] = [];
  let workspaces: readonly WorkspaceListItem[] = [];
  const settings = {
    workspaceId: ACME,
    name: 'TEST-ONLY Business',
    timezone: 'Asia/Kolkata',
    category: 'Fashion',
    country: 'IN',
    currency: 'INR',
    description: null,
    websiteUrl: null,
    taxId: null,
    companyEmail: 'owner@example.test',
    version: '2026-12-30T10:15:30.123Z',
    lockedFields: ['country', 'currency'],
    readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: true },
  };

  /** A refusal in the API's error envelope. */
  const refusal = (status: number, code: string) =>
    Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });

  /** The roster of one workspace; every name says which workspace it belongs to, and no change is offered. */
  function roster(workspaceId: string) {
    const isAcme = workspaceId === ACME;
    const selfId = uuid(isAcme ? 41 : 42);
    return Response.json(
      memberManagementResponseSchema.parse({
        workspaceId,
        currentMemberId: selfId,
        writesEnabled: false,
        members: [
          {
            id: selfId,
            displayName: `TEST-ONLY ${isAcme ? 'Acme' : 'Globex'} owner`,
            role: workspaces.find((item) => item.id === workspaceId)?.role ?? WorkspaceRole.AGENT,
            joinedAt: '2026-11-01T10:00:00.000Z',
            version: '10',
            isCurrent: true,
            assignableRoles: [],
            canRemove: false,
          },
        ],
      })
    );
  }

  /** Answers one synthetic request from the typed client. */
  function serve(url: URL, init?: RequestInit): Response {
    const [, api, workspaceSegment, workspaceId = '', ...rest] = url.pathname.split('/');
    const route = rest.join('/');
    const method = init?.method ?? 'GET';
    if (api === 'api' && workspaceSegment === 'workspaces' && method === 'GET') {
      if (workspaceId === ACME && route === 'business-settings') {
        return Response.json(
          businessSettingsResponseSchema.parse({
            settings: { ...settings },
            actorMemberId: uuid(41),
          })
        );
      }
      if (route === 'write-capabilities') {
        const workspace = workspaces.find((item) => item.id === workspaceId);
        if (!workspace) return refusal(404, 'workspace_not_found');
        return Response.json(
          workspaceWriteCapabilitiesSchema.parse({
            workspaceId,
            memberId: uuid(workspaceId === ACME ? 41 : 42),
            currency: 'INR',
            permissions: workspace.permissions,
            canCreateOrder: false,
            canCreateProduct: false,
            canAdjustStock: false,
          })
        );
      }
      if (route === 'members/management') {
        if (
          new Headers(init?.headers).get('X-Expected-Member-Id') !==
          uuid(workspaceId === ACME ? 41 : 42)
        )
          return refusal(404, 'workspace_not_found');
        return roster(workspaceId);
      }
    }
    unexpected.push(`${method} ${url.pathname}`);
    return refusal(404, 'not_found');
  }

  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => serve(new URL(String(input)), init)
  );
  const transport = createApiClient('http://api.test', { fetch: fetchMock });
  /** Every request the typed client sent, with its parsed URL and method. */
  const requests = () =>
    fetchMock.mock.calls.map(([input, init]) => ({
      url: new URL(String(input)),
      method: init?.method ?? 'GET',
    }));
  /** The requests sent to one workspace route, such as `business-settings`. */
  const requestsTo = (workspaceId: string, route: string) =>
    requests().filter(({ url }) => url.pathname === `/api/workspaces/${workspaceId}/${route}`);
  return {
    unexpected,
    fetchMock,
    transport,
    requests,
    requestsTo,
    setWorkspaces: (next: readonly WorkspaceListItem[]) => {
      workspaces = next;
    },
  };
}

type Server = ReturnType<typeof createServer>;
type RoutePath = '/settings' | '/business-settings' | '/members' | '/account-settings';
const ROUTES = {
  '/settings': SettingsRoute,
  '/business-settings': BusinessSettingsRoute,
  '/members': MembersRoute,
  '/account-settings': AccountSettingsRoute,
} as const;

/** Stands in for the Expo Router navigator and the shell's business switcher: it only picks which real route is mounted and which workspace is selected. */
function JourneyHost({ initial, navigated }: { initial: RoutePath; navigated: string[] }) {
  const [path, setPath] = useState<RoutePath>(initial);
  const [, setRefreshCount] = useState(0);
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  useLayoutEffect(() => {
    mockNavigate = (href) => {
      navigated.push(href);
      if (href in ROUTES) setPath(href as RoutePath);
    };
  }, [navigated]);
  const Route = ROUTES[path];
  return (
    <>
      <Pressable
        accessibilityLabel="Test host: back to settings"
        accessibilityRole="button"
        onPress={() => setPath('/settings')}
      >
        <Text>back</Text>
      </Pressable>
      {workspaces.map((workspace) => (
        <Pressable
          accessibilityLabel={`Test host: switch to ${workspace.name}`}
          accessibilityRole="button"
          key={workspace.id}
          onPress={() => selectWorkspace(workspace.id)}
        >
          <Text>{workspace.name}</Text>
        </Pressable>
      ))}
      <Pressable
        accessibilityLabel="Test host: refresh"
        accessibilityRole="button"
        onPress={() => setRefreshCount((count) => count + 1)}
      >
        <Text>refresh</Text>
      </Pressable>
      <Route />
    </>
  );
}

let server: Server;
let queryClient: QueryClient;
let navigated: string[];
let setWorkspaces: (next: readonly WorkspaceListItem[]) => void = () => undefined;
let initialWorkspaces: readonly WorkspaceListItem[];

/** The providers every workspace route runs under in the app: theme, query client, typed transport and the real workspace provider. */
function SessionWrapper({ children }: PropsWithChildren) {
  const [workspaces, setList] = useState(initialWorkspaces);
  useLayoutEffect(() => {
    setWorkspaces = setList;
  }, []);
  const [storage] = useState(() => createMemoryStorage().storage);
  const [themeStorage] = useState(() => ({ read: () => 'light' as const, write: jest.fn() }));
  return (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={server.transport}>
          <JourneySelectionHost>
            <WorkspaceProvider storage={storage} userId="user-1" workspaces={workspaces}>
              {children}
            </WorkspaceProvider>
          </JourneySelectionHost>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** The real selection host commits current root/session/client identity before private reads. */
function JourneySelectionHost({ children }: PropsWithChildren) {
  const root = useRootSessionDispatch();
  const authority = root?.proof?.authority;
  const sessionId = authority?.kind === 'signed-in' ? authority.sessionId : undefined;
  return (
    <WorkspaceSelectionHostProvider
      sessionId={sessionId}
      client={server.transport}
      isSettled={Boolean(sessionId && root?.proof?.access?.canUseWorkspace)}
    >
      {children}
    </WorkspaceSelectionHostProvider>
  );
}
let rootSession: ReturnType<typeof createRootSessionProofFixture>;

/** Adds the synthetic root session authority, read from the same session the SDK stand-in serves, around the workspace providers. */
function RootedSessionWrapper({ children }: PropsWithChildren) {
  return (
    <rootSession.Wrapper>
      <SessionWrapper>{children}</SessionWrapper>
    </rootSession.Wrapper>
  );
}

/** Mounts the host on one route inside the session providers. */
async function openJourney(
  initial: RoutePath,
  role: WorkspaceRole = WorkspaceRole.OWNER,
  withWebMembership = true
) {
  initialWorkspaces = buildWorkspaces(role);
  server.setWorkspaces(initialWorkspaces);
  rootSession = createRootSessionProofFixture(() => mockSession);
  if (!withWebMembership) {
    platformOverride = jest.replaceProperty(Platform, 'OS', 'android');
    // This is the foreground Account-only fallback, not a background private route.
    AppState.currentState = 'active';
  } else {
    browser = installFakeBrowser();
    Object.assign(document, { visibilityState: 'visible', hasFocus: () => true });
    (globalThis as { window?: unknown }).window = {
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
  }
  const mounted = await render(<JourneyHost initial={initial} navigated={navigated} />, {
    wrapper: RootedSessionWrapper,
  });
  if (initial === '/settings' && withWebMembership)
    await screen.findByText(LANDING_COPY.subtitleFor('Acme'));
  return mounted;
}

/** Presses a test-host button. */
const hostPress = async (label: string) => {
  if (label === 'refresh')
    await act(async () => {
      rootSession.notify();
      mockAtomListeners.forEach((notify) => notify());
    });
  return fireEvent.press(screen.getByRole('button', { name: `Test host: ${label}` }));
};
/** Finds a landing row by its title; its accessible name is "title, description". */
const row = (title: string) => screen.queryByRole('button', { name: new RegExp(`^${title},`) });
/** The landing rows currently on screen, by title. */
const rowTitles = () =>
  within(screen.getByTestId('settings-entries'))
    .getAllByRole('button')
    .map((button) => String(button.props.accessibilityLabel).split(',')[0]);
/** The query keys still cached whose root is one of the private reads, to prove none outlives its screen. */
const cachedPrivateKeys = () =>
  queryClient
    .getQueryCache()
    .findAll()
    .filter((query) => query.state.data !== undefined)
    .map((query) => String(query.queryKey[0]))
    .filter((root) => root === 'business-settings' || root === 'workspace-member-management');

/** Landing may request only canonical no-store membership proof, never business or roster data. */
function expectOnlyMembershipReads() {
  expect(server.requests().length).toBeGreaterThan(0);
  expect(
    server
      .requests()
      .every(({ url, method }) => method === 'GET' && url.pathname.endsWith('/write-capabilities'))
  ).toBe(true);
  for (const [, init] of server.fetchMock.mock.calls) expect(init?.cache).toBe('no-store');
}
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalWindow = (globalThis as { window?: unknown }).window;
const originalAppState = AppState.currentState;
let browser: ReturnType<typeof installFakeBrowser> | undefined;
let platformOverride: { restore(): void } | undefined;
const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(mockHandlers)) delete mockHandlers[key];
  server = createServer();
  queryClient = createTestQueryClient();
  mockSession = buildSession();
  mockAtomListeners.clear();
  browser = undefined;
  platformOverride = undefined;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  onlineManager.setOnline(true);
  navigated = [];
  mockNavigate = () => undefined;
  setWorkspaces = () => undefined;
});
afterEach(() => {
  browser?.restore();
  platformOverride?.restore();
  AppState.currentState = originalAppState;
  (globalThis as { window?: unknown }).window = originalWindow;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
  onlineManager.setOnline(true);
  // Nothing outside the synthetic server was reached, no write of any kind was sent, and no email was requested.
  expect(server.unexpected).toEqual([]);
  expect(server.requests().filter(({ method }) => method !== 'GET')).toEqual([]);
  for (const [input, init] of server.fetchMock.mock.calls) {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/write-capabilities') || path.endsWith('/members/management'))
      expect(init?.cache).toBe('no-store');
  }
  expect(
    server
      .requests()
      .filter(
        ({ url }) =>
          !/\/(business-settings|members\/management|write-capabilities)$/.test(url.pathname)
      )
  ).toEqual([]);
  for (const call of Object.values(authClient.emailOtp)) expect(call).not.toHaveBeenCalled();
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Settings landing journey, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('the dedicated native route without current connection proof shows just Account, no business name, links, plan or request', async () => {
    await openJourney('/settings', WorkspaceRole.OWNER, false);
    expect(await screen.findByText(LANDING_COPY.workspaceUnconfirmedTitle)).toBeOnTheScreen();
    expect(rowTitles()).toEqual(['Account']);
    expect(screen.queryByText(LANDING_COPY.subtitleFor('Acme'))).toBeNull();
    expect(screen.queryByTestId('plan-comparison')).toBeNull();
    expect(server.fetchMock).not.toHaveBeenCalled();
    await fireEvent.press(row('Account')!);
    expect(await screen.findByText(/current@example\.com/)).toBeOnTheScreen();
    expect(server.fetchMock).not.toHaveBeenCalled();
  });

  it('reads only canonical membership on landing, then walks into Business settings, Team and Account and back', async () => {
    await openJourney('/settings');

    // The actual landing obtains one canonical no-store membership proof; the destinations do not load until opened.
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account']);
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
    expectOnlyMembershipReads();

    // Business settings: the real route, one authorised read of this workspace, then back to a clean landing.
    await fireEvent.press(row('Business settings')!);
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(1);
    await hostPress('back to settings');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(screen.queryByDisplayValue('TEST-ONLY Business')).toBeNull();
    expect(cachedPrivateKeys()).toEqual([]);

    // Team obtains its own fresh proof for this read-only roster.
    const priorMembershipProofs = server.requestsTo(ACME, 'write-capabilities').length;
    await fireEvent.press(row('Team')!);
    expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
    expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'members/management')).toHaveLength(1);
    expect(server.requestsTo(ACME, 'write-capabilities')).toHaveLength(priorMembershipProofs + 1);
    await hostPress('back to settings');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(cachedPrivateKeys()).toEqual([]);

    // Account: the signed-in address; no roster or settings from the screens before it.
    await fireEvent.press(row('Account')!);
    expect(await screen.findByText(/current@example\.com/)).toBeOnTheScreen();
    expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();
    await hostPress('back to settings');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();

    expect(navigated).toEqual(['/business-settings', '/members', '/account-settings']);
    expect(
      server.requests().filter(({ url }) => !url.pathname.endsWith('/write-capabilities'))
    ).toHaveLength(2);
    expect(cachedPrivateKeys()).toEqual([]);
  });

  it('shows the plan comparison as information with no control, and sends only membership proof', async () => {
    await openJourney('/settings');
    const plans = await screen.findByTestId('plan-comparison');
    expect(within(plans).getAllByRole('header').length).toBeGreaterThanOrEqual(4);
    expect(within(plans).queryByRole('button')).toBeNull();
    expect(within(plans).queryByRole('radio')).toBeNull();
    expect(within(plans).getByText(LANDING_COPY.planInfoOnly)).toBeOnTheScreen();
    expect(
      within(plans).queryByText(/upgrade|buy|subscribe|checkout|purchase|pay now|choose (a )?plan/i)
    ).toBeNull();
    expect(navigated).toEqual([]);
    expectOnlyMembershipReads();
  });

  it('follows the business: switching owner to agent drops Business settings and reads only membership proof', async () => {
    await openJourney('/settings');
    expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account']);

    await hostPress('switch to Globex');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Globex'))).toBeOnTheScreen();
    expect(rowTitles()).toEqual(['Team', 'Account']);
    expect(screen.getByText(LANDING_COPY.hiddenNotice)).toBeOnTheScreen();
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();

    await hostPress('switch to Acme');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account']);
    expect(screen.queryByText(LANDING_COPY.hiddenNotice)).toBeNull();
    expectOnlyMembershipReads();
    expect(server.requestsTo(GLOBEX, 'write-capabilities')).toHaveLength(1);
    expect(server.requestsTo(ACME, 'write-capabilities')).toHaveLength(2);
  });

  it('follows a changed permission set, and the destination refuses a revoked permission without reading', async () => {
    await openJourney('/settings');
    expect(row('Business settings')).toBeOnTheScreen();

    // Business settings was revoked while the person was on another screen.
    await fireEvent.press(row('Business settings')!);
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    await setWorkspacesInAct(buildWorkspaces(WorkspaceRole.OWNER, ['members.view', 'plan.view']));
    expect(await screen.findByText(SETTINGS_COPY.denied)).toBeOnTheScreen();
    expect(screen.queryByDisplayValue('TEST-ONLY Business')).toBeNull();
    expect(cachedPrivateKeys()).toEqual([]);

    await hostPress('back to settings');
    expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
    expect(rowTitles()).toEqual(['Team', 'Account']);
    expect(screen.getByText(LANDING_COPY.hiddenNotice)).toBeOnTheScreen();
    expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();

    // Plan view revoked too: the comparison goes, the rest stays.
    await setWorkspacesInAct(buildWorkspaces(WorkspaceRole.OWNER, ['members.view']));
    await waitFor(() => expect(rowTitles()).toEqual(['Team', 'Account']));
    expect(screen.queryByTestId('plan-comparison')).toBeNull();

    // Restored: the settings are read again from the server, not remembered.
    await setWorkspacesInAct(buildWorkspaces(WorkspaceRole.OWNER));
    await waitFor(() => expect(row('Business settings')).toBeOnTheScreen());
    await fireEvent.press(row('Business settings')!);
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(2);
  });

  it.each([
    ['refetching', () => buildSession({ isRefetching: true })],
    ['erroring', () => buildSession({ error: new Error('TEST-ONLY session error') })],
    ['belonging to another user', () => buildSession({ sessionUserId: 'user-2' })],
  ])(
    'hides every link while the session is %s, and offers them again once it settles',
    async (_name, bad) => {
      await openJourney('/settings');
      expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account']);

      mockSession = bad();
      await hostPress('refresh');
      expect(
        screen.queryByRole('button', { name: /^(Business settings|Team|Channels|Account),/ })
      ).toBeNull();
      expect(screen.queryByTestId('plan-comparison')).toBeNull();
      expect(screen.queryByTestId('settings-entries')).toBeNull();

      mockSession = buildSession();
      await hostPress('refresh');
      await waitFor(() =>
        expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account'])
      );
      expectOnlyMembershipReads();
    }
  );

  describe('retained press callbacks from a closed visit of the landing', () => {
    /** The handler from the currently proved initial opening, retained after the screen changes. */
    const firstHandler = (entry: string) => {
      const handler = mockHandlers[`settings-entry-${entry}`]?.at(-1);
      if (!handler) throw new Error(`No handler was rendered for ${entry}`);
      return handler;
    };
    /** The handler the latest render gave a landing row. */
    const latestHandler = (entry: string) => mockHandlers[`settings-entry-${entry}`]!.at(-1)!;

    it('refuses them after A to B to A across businesses, and accepts only the new visit', async () => {
      await openJourney('/settings');
      const staleBusiness = firstHandler('business');
      const staleAccount = firstHandler('account');

      await hostPress('switch to Globex');
      expect(await screen.findByText(LANDING_COPY.subtitleFor('Globex'))).toBeOnTheScreen();
      await hostPress('switch to Acme');
      expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();

      staleBusiness();
      staleAccount();
      expect(navigated).toEqual([]);
      await act(async () => {
        latestHandler('business')();
      });
      expect(navigated).toEqual(['/business-settings']);
      expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    });

    it.each([
      ['a refetching session', () => buildSession({ isRefetching: true })],
      ['a session error', () => buildSession({ error: new Error('TEST-ONLY session error') })],
      ['a session of another user', () => buildSession({ sessionUserId: 'user-2' })],
    ])('refuses them during %s and after it settles again', async (_name, bad) => {
      await openJourney('/settings');
      const staleTeam = firstHandler('team');

      mockSession = bad();
      await hostPress('refresh');
      staleTeam();
      expect(navigated).toEqual([]);

      mockSession = buildSession();
      await hostPress('refresh');
      await waitFor(() =>
        expect(rowTitles()).toEqual(['Business settings', 'Team', 'Channels', 'Account'])
      );
      staleTeam();
      expect(navigated).toEqual([]);
      expectOnlyMembershipReads();
    });

    it('refuses them after sign-out and after a different signed-in user', async () => {
      await openJourney('/settings');
      const staleAccount = firstHandler('account');

      mockSession = { ...buildSession(), data: null as never };
      await hostPress('refresh');
      staleAccount();

      const other = buildSession();
      other.data.user.id = 'user-2';
      other.data.session = { id: 'session-2', userId: 'user-2' };
      mockSession = other;
      await hostPress('refresh');
      staleAccount();
      expect(navigated).toEqual([]);
    });

    it('refuses them once a permission is revoked, so Business settings is never opened from an old press', async () => {
      await openJourney('/settings');
      const staleBusiness = firstHandler('business');
      const staleTeam = firstHandler('team');

      await setWorkspacesInAct(buildWorkspaces(WorkspaceRole.OWNER, ['members.view', 'plan.view']));
      await waitFor(() => expect(rowTitles()).toEqual(['Team', 'Account']));
      staleBusiness();
      staleTeam();
      expect(navigated).toEqual([]);
      await act(async () => {
        latestHandler('team')();
      });
      expect(navigated).toEqual(['/members']);
      expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(0);
    });

    it('refuses them once the landing is closed by a navigation, and after coming back', async () => {
      await openJourney('/settings');
      const staleAccount = firstHandler('account');
      const staleTeam = firstHandler('team');
      const priorMembershipProofs = server.requestsTo(ACME, 'write-capabilities').length;

      await act(async () => {
        latestHandler('team')();
      });
      expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
      expect(server.requestsTo(ACME, 'write-capabilities')).toHaveLength(priorMembershipProofs + 1);
      expect(server.requestsTo(ACME, 'members/management')).toHaveLength(1);
      staleAccount();
      expect(navigated).toEqual(['/members']);

      await hostPress('back to settings');
      expect(await screen.findByText(LANDING_COPY.subtitleFor('Acme'))).toBeOnTheScreen();
      staleTeam();
      staleAccount();
      expect(navigated).toEqual(['/members']);
    });
  });

  describe.each([
    [WorkspaceRole.OWNER, ['Business settings', 'Team', 'Channels', 'Account'], true],
    [WorkspaceRole.ADMIN, ['Business settings', 'Team', 'Channels', 'Account'], true],
    [WorkspaceRole.MODERATOR, ['Team', 'Account'], false],
    [WorkspaceRole.AGENT, ['Team', 'Account'], false],
  ])('as %s', (role, titles, mayOpenBusinessSettings) => {
    it('offers exactly the proved sections the role may use, with the plan comparison and no private destination read', async () => {
      await openJourney('/settings', role);
      expect(rowTitles()).toEqual(titles);
      expect(screen.getByTestId('plan-comparison')).toBeOnTheScreen();
      expect(Boolean(screen.queryByText(LANDING_COPY.hiddenNotice))).toBe(!mayOpenBusinessSettings);
      expectOnlyMembershipReads();
    });

    it('meets the same decision when the Business settings route is opened directly', async () => {
      await openJourney('/business-settings', role);
      if (mayOpenBusinessSettings) {
        expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
        expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(1);
      } else {
        expect(await screen.findByText(SETTINGS_COPY.denied)).toBeOnTheScreen();
        expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(0);
      }
    });
  });
});

/** Replaces the workspace list the real provider holds, the way a refreshed workspaces query would. */
async function setWorkspacesInAct(next: readonly WorkspaceListItem[]) {
  await act(async () => {
    server.setWorkspaces(next);
    setWorkspaces(next);
  });
}
