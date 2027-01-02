// Route acceptance for Business Settings, Team and Account as one signed-in session. It mounts the actual route entry points
// inside the real workspace provider and talks to a typed synthetic transport (the real Hono RPC client over an in-process fake
// fetch whose bodies are validated by the shared contract schemas). Only the Better Auth session and the Expo Router navigator
// are stood in for. No network, provider, email or live account, team or settings data is used, and no write is ever sent except
// the explicitly synthetic business-settings saves a test makes. The per-screen suites mock the workspace context and the API
// client; this file covers what they cannot: the real provider, the real client, and moving between the three routes.
// The layout classes (sm:/lg:) are not computed by Jest, so wide and narrow runs prove that behaviour and accessibility
// props do not depend on the width, not that the layout is right. It is not a screen reader, a browser or a device run.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  memberManagementResponseSchema,
  updateBusinessSettingsInputSchema,
  workspaceWriteCapabilitiesSchema,
  WorkspaceRole,
  type Permission,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Dimensions, Pressable, Text } from 'react-native';

import AccountSettingsRoute from '@/app/(workspace)/account-settings';
import BusinessSettingsRoute from '@/app/(workspace)/business-settings';
import MembersRoute from '@/app/(workspace)/members';
import { BUSINESS_SETTINGS_STRINGS as SETTINGS_COPY } from '@/settings/constants';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { WorkspaceProvider, useWorkspaceContext } from '@/shell/workspaceContext';
import { MEMBERS_COPY } from '@/workspaceMembers/constants';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';
import { installFakeBrowser } from '../../utils/fakeBrowser';
import { buildWindow } from '../../utils/quickEditFixtures';
import { createMemoryStorage, createTestQueryClient } from '../../utils/shellTestProviders';

const mockNativeConnection = { getSnapshot: () => 1, subscribe: () => () => undefined };
jest.mock('@/providers/queryProvider', () => ({
  ...jest.requireActual('@/providers/queryProvider'),
  useNativeConnectionProof: () => mockNativeConnection,
}));
const mockNavigation = { isFocused: () => true, addListener: () => () => undefined };
jest.mock('expo-router', () => ({
  useNavigation: () => mockNavigation,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual('react').useLayoutEffect(effect, [effect]),
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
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
let rootFixture: ReturnType<typeof createRootSessionProofFixture>;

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
const OWNER_PERMISSIONS: Permission[] = ['workspace.settings', 'members.view'];
const TEAM_ONLY_PERMISSIONS: Permission[] = ['members.view'];

/** Acme gives this synthetic person owner rights; Globex lets them see the team but not the business settings. */
function buildWorkspaces(acmePermissions: Permission[]): readonly WorkspaceListItem[] {
  return [
    {
      id: ACME,
      name: 'Acme',
      timezone: 'Asia/Kolkata',
      role: WorkspaceRole.OWNER,
      permissions: acmePermissions,
    },
    {
      id: GLOBEX,
      name: 'Globex',
      timezone: 'Asia/Kolkata',
      role: WorkspaceRole.AGENT,
      permissions: TEAM_ONLY_PERMISSIONS,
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

/** Distinguishes one synthetic server version from the next; a real write always moves it forward. */
const versionAfter = (writes: number) =>
  new Date(Date.UTC(2026, 11, 30, 10, 15, 30, 123 + writes)).toISOString();

type PatchMode = 'ok' | 'lost' | 'hold';

/** The synthetic server: one Acme settings row, a roster per workspace, scripted refusals and a log of every write. */
function createServer() {
  const state = {
    settings: {
      workspaceId: ACME,
      name: 'TEST-ONLY Business',
      timezone: 'Asia/Kolkata',
      category: 'Fashion',
      country: 'IN',
      currency: 'INR',
      description: null as string | null,
      websiteUrl: null as string | null,
      taxId: null as string | null,
      companyEmail: 'owner@example.test' as string | null,
      version: versionAfter(0),
      lockedFields: ['country', 'currency'],
      readiness: { orderCurrencySupported: true, taxIdProvided: false, companyEmailProvided: true },
    },
    writes: 0,
    patches: [] as Record<string, unknown>[],
    patchMode: 'ok' as PatchMode,
    held: undefined as { resolve: () => void } | undefined,
    refusals: {} as Record<string, { status: number; code: string }>,
    unexpected: [] as string[],
    workspaces: buildWorkspaces(OWNER_PERMISSIONS),
  };

  /** A refusal in the API's error envelope. */
  const refusal = (status: number, code: string) =>
    Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });
  /** The current synthetic settings row as the contract-validated response body. */
  const settingsResponse = () =>
    Response.json(
      businessSettingsResponseSchema.parse({
        settings: { ...state.settings },
        actorMemberId: uuid(41),
      })
    );

  /** Applies a validated change to the synthetic row, or answers the stale-version refusal. */
  function applyPatch(body: unknown): Response {
    const { expectedVersion, expectedMemberId, ...changes } =
      updateBusinessSettingsInputSchema.parse(body);
    if (expectedMemberId !== uuid(41)) return refusal(404, 'workspace_not_found');
    if (expectedVersion !== state.settings.version) {
      return refusal(409, 'settings_version_conflict');
    }
    state.writes += 1;
    state.patches.push(changes);
    Object.assign(state.settings, changes, { version: versionAfter(state.writes) });
    return settingsResponse();
  }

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
            role: isAcme ? WorkspaceRole.OWNER : WorkspaceRole.AGENT,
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
  function serve(url: URL, init?: RequestInit): Response | Promise<Response> {
    const [, api, workspaces, workspaceId = '', ...rest] = url.pathname.split('/');
    const route = rest.join('/');
    const method = init?.method ?? 'GET';
    const scripted = state.refusals[`${workspaceId}/${route}`];
    if (scripted) return refusal(scripted.status, scripted.code);
    if (api === 'api' && workspaces === 'workspaces') {
      if (workspaceId === ACME && route === 'business-settings') {
        if (method === 'GET') return settingsResponse();
        if (method === 'PATCH') {
          const body: unknown = JSON.parse(String(init?.body));
          if (state.patchMode === 'ok') return applyPatch(body);
          if (state.patchMode === 'lost') {
            // The server applied the change, but the answer never reached the client.
            applyPatch(body);
            return Promise.reject(new TypeError('Network request failed'));
          }
          return new Promise<Response>((resolve) => {
            state.held = { resolve: () => resolve(applyPatch(body)) };
          });
        }
      }
      // The current-member proof names this member and the permissions they hold now.
      if (route === 'write-capabilities' && method === 'GET') {
        const workspace = state.workspaces.find((item) => item.id === workspaceId);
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
      if (route === 'members/management' && method === 'GET') {
        if (
          new Headers(init?.headers).get('X-Expected-Member-Id') !==
          uuid(workspaceId === ACME ? 41 : 42)
        ) {
          return refusal(404, 'workspace_not_found');
        }
        return roster(workspaceId);
      }
    }
    state.unexpected.push(`${method} ${url.pathname}`);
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
  const requestsTo = (workspaceId: string, route: string, method?: string) =>
    requests().filter(
      (request) =>
        request.url.pathname === `/api/workspaces/${workspaceId}/${route}` &&
        (method === undefined || request.method === method)
    );
  return { state, fetchMock, transport, requests, requestsTo };
}

type Server = ReturnType<typeof createServer>;
type RouteName = 'business-settings' | 'members' | 'account-settings';
const ROUTES = {
  'business-settings': BusinessSettingsRoute,
  members: MembersRoute,
  'account-settings': AccountSettingsRoute,
} as const;
const ROUTE_LABELS: Record<RouteName, string> = {
  'business-settings': 'business settings',
  members: 'team',
  'account-settings': 'account',
};

/** Stands in for the Expo Router navigator and the shell's business switcher: it only picks which real route is mounted and which workspace is selected. */
function JourneyHost({ initial }: { initial: RouteName }) {
  const [routeName, setRouteName] = useState<RouteName>(initial);
  const [, setRefreshCount] = useState(0);
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  const Route = ROUTES[routeName];
  return (
    <>
      {(Object.keys(ROUTES) as RouteName[]).map((name) => (
        <Pressable
          accessibilityLabel={`Test host: go to ${ROUTE_LABELS[name]}`}
          accessibilityRole="button"
          key={name}
          onPress={() => setRouteName(name)}
        >
          <Text>{name}</Text>
        </Pressable>
      ))}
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
let setWorkspaces: (next: readonly WorkspaceListItem[]) => void = () => undefined;

/** The providers every workspace route runs under in the app: theme, query client, typed transport and the real workspace provider. */
function SessionWrapper({ children }: PropsWithChildren) {
  const [workspaces, setList] = useState(() => buildWorkspaces(OWNER_PERMISSIONS));
  useLayoutEffect(() => {
    setWorkspaces = setList;
  }, []);
  useLayoutEffect(() => {
    server.state.workspaces = workspaces;
  }, [workspaces]);
  const [storage] = useState(() => createMemoryStorage().storage);
  const [themeStorage] = useState(() => ({ read: () => 'light' as const, write: jest.fn() }));
  return (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={server.transport}>
          <TeamSelectionHost>
            <WorkspaceProvider storage={storage} userId="user-1" workspaces={workspaces}>
              {children}
            </WorkspaceProvider>
          </TeamSelectionHost>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** The real W30 selection host consumes the same exact synthetic F session proof and API client. */
function TeamSelectionHost({ children }: PropsWithChildren) {
  const root = useRootSessionDispatch();
  const session = root?.proof?.authority;
  const sessionId = session?.kind === 'signed-in' ? session.sessionId : undefined;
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

/** Adds the synthetic root session authority, read from the same session the SDK stand-in serves, around the workspace providers. */
function RootedSessionWrapper({ children }: PropsWithChildren) {
  return (
    <rootFixture.Wrapper>
      <SessionWrapper>{children}</SessionWrapper>
    </rootFixture.Wrapper>
  );
}

/** Mounts the host on one route inside the session providers. */
async function openJourney(initial: RouteName) {
  rootFixture = createRootSessionProofFixture(() => mockSession);
  return render(<JourneyHost initial={initial} />, { wrapper: RootedSessionWrapper });
}

/** Finds a settings field by its visible label; a required field's label carries a trailing asterisk. */
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`));
/** Presses a test-host button. */
const goTo = async (label: string) => {
  if (label === 'refresh')
    await act(async () => {
      rootFixture.notify();
      mockAtomListeners.forEach((notify) => notify());
    });
  return fireEvent.press(screen.getByRole('button', { name: `Test host: ${label}` }));
};
/** The query keys still cached whose root is one of the private reads, to prove none outlives its screen. */
const cachedPrivateKeys = () =>
  queryClient
    .getQueryCache()
    .findAll()
    .filter((query) => query.state.data !== undefined)
    .map((query) => String(query.queryKey[0]))
    .filter((root) => root === 'business-settings' || root === 'workspace-member-management');

/** Waits for the current-member check a first edit starts, so Save is offered. */
const waitForProof = () =>
  waitFor(() => expect(screen.queryByText(SETTINGS_COPY.accessChecking)).toBeNull());

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
const originalWindow = (globalThis as { window?: unknown }).window;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
let browser: ReturnType<typeof installFakeBrowser> | undefined;
/** Runs the rest of a test as a browser: editing is offered on web only, since nothing proves a device's connection. */
function goWeb() {
  browser = installFakeBrowser();
  Object.assign(document, { visibilityState: 'visible', hasFocus: () => true });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  (globalThis as { window?: unknown }).window = {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
}
beforeEach(() => {
  jest.clearAllMocks();
  AppState.currentState = 'active';
  browser = undefined;
  server = createServer();
  queryClient = createTestQueryClient();
  mockSession = buildSession();
  mockAtomListeners.clear();
  setWorkspaces = () => undefined;
});
afterEach(() => {
  browser?.restore();
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
  (globalThis as { window?: unknown }).window = originalWindow;
  // Nothing outside the synthetic server was reached, no member or account write was sent, and no email was requested.
  expect(server.state.unexpected).toEqual([]);
  expect(
    server
      .requests()
      .filter(
        ({ url }) =>
          url.pathname.includes('/members/') &&
          url.pathname !== `/api/workspaces/${ACME}/members/management` &&
          url.pathname !== `/api/workspaces/${GLOBEX}/members/management`
      )
  ).toEqual([]);
  expect(
    server
      .requests()
      .filter(({ method }) => method === 'POST' || method === 'DELETE' || method === 'PUT')
  ).toEqual([]);
  for (const call of Object.values(authClient.emailOtp)) expect(call).not.toHaveBeenCalled();
  queryClient.clear();
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Business settings, Team and Account, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  it('walks Business settings → Team → Account on the real provider and client, leaving no private data behind', async () => {
    goWeb();
    await openJourney('business-settings');

    // Business settings: one authorised, uncached read of the selected workspace.
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings', 'GET')).toHaveLength(1);
    expect(server.fetchMock.mock.calls[0]![1]?.cache).toBe('no-store');

    // An invalid draft is announced, sends nothing, and is not carried to the next screen.
    await fireEvent.changeText(field('Business name'), '');
    await waitForProof();
    await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.save }));
    expect(await screen.findByText(SETTINGS_COPY.checkFields)).toBeOnTheScreen();
    const message = String(field('Business name').props.accessibilityHint).replace(
      'Required. ',
      ''
    );
    expect(screen.getByRole('alert', { name: message })).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(0);

    // Team must obtain its own proof after the Business edit proof.
    const businessProofCount = server.requestsTo(ACME, 'write-capabilities', 'GET').length;
    expect(businessProofCount).toBe(1);
    // Team: this workspace's roster only, read-only, and nothing of the settings form remains.
    await goTo('go to team');
    expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
    expect(screen.getByText(MEMBERS_COPY.writesDisabledHint)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /Remove|Leave workspace|^Make / })).toBeNull();
    expect(screen.queryByLabelText(/^Business name/)).toBeNull();
    expect(server.requestsTo(ACME, 'write-capabilities', 'GET')).toHaveLength(
      businessProofCount + 1
    );
    expect(server.requestsTo(ACME, 'members/management', 'GET')).toHaveLength(1);
    expect(cachedPrivateKeys()).toEqual(['workspace-member-management']);

    // Account: the signed-in address, no roster, no settings, and no email was asked for.
    await goTo('go to account');
    expect(await screen.findByText(/current@example\.com/)).toBeOnTheScreen();
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();
    expect(cachedPrivateKeys()).toEqual([]);
    await waitFor(() =>
      expect(
        queryClient
          .getQueryCache()
          .findAll({ queryKey: ['workspace-write-capabilities'] })
          .some((query) => query.state.data !== undefined)
      ).toBe(false)
    );

    // Back in Business settings: the abandoned draft is gone and the server is asked again.
    await goTo('go to business settings');
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(screen.queryByText(SETTINGS_COPY.checkFields)).toBeNull();
    expect(server.requestsTo(ACME, 'business-settings', 'GET')).toHaveLength(2);
  });

  it('names every settings field with the keyboard it needs, and keeps country and currency read-only', async () => {
    await openJourney('business-settings');
    await screen.findByDisplayValue('TEST-ONLY Business');

    expect(field('Business name')).toHaveProp('accessibilityHint', 'Required.');
    expect(field('Business name')).toHaveProp('autoComplete', 'organization');
    expect(field('Timezone')).toHaveProp(
      'accessibilityHint',
      'Required. A timezone name such as Asia/Kolkata.'
    );
    expect(field('Website')).toHaveProp('keyboardType', 'url');
    expect(field('Website')).toHaveProp('autoCapitalize', 'none');
    expect(field('Company email')).toHaveProp('keyboardType', 'email-address');
    expect(field('Company email')).toHaveProp('autoComplete', 'email');
    expect(field('Description')).toHaveProp('multiline', true);
    // Locked facts are shown but cannot be focused for editing, and the form offers no way to send them.
    expect(field('Country')).toHaveProp('editable', false);
    expect(field('Currency')).toHaveProp('editable', false);
    expect(screen.getByRole('header', { name: SETTINGS_COPY.title })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: SETTINGS_COPY.save })).toBeDisabled();
    expect(screen.getByRole('button', { name: SETTINGS_COPY.discard })).toBeDisabled();
  });

  it("closes the discard confirmation on the dialog's escape request and keeps the draft", async () => {
    goWeb();
    await openJourney('business-settings');
    await screen.findByDisplayValue('TEST-ONLY Business');
    await fireEvent.changeText(field('Business name'), 'Draft name');
    await waitForProof();
    await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.discard }));

    const dialog = await screen.findByLabelText(SETTINGS_COPY.discardTitle);
    expect(dialog).toHaveProp('accessibilityViewIsModal', true);
    await fireEvent(dialog, 'accessibilityEscape');
    expect(screen.queryByLabelText(SETTINGS_COPY.discardTitle)).toBeNull();
    expect(screen.getByDisplayValue('Draft name')).toBeOnTheScreen();

    // Confirming restores the saved values and sends nothing.
    await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.discard }));
    await fireEvent.press(
      await screen.findByRole('button', { name: SETTINGS_COPY.discardConfirm })
    );
    expect(screen.getByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(0);
  });

  it('shows one workspace at a time: a switch to Globex denies settings with no request, shows only Globex’s team, and a switch back reads Acme again', async () => {
    await openJourney('business-settings');
    await screen.findByDisplayValue('TEST-ONLY Business');
    const callsBeforeSwitch = server.fetchMock.mock.calls.length;

    await goTo('switch to Globex');
    expect(await screen.findByText(SETTINGS_COPY.denied)).toBeOnTheScreen();
    expect(screen.queryByDisplayValue('TEST-ONLY Business')).toBeNull();
    expect(server.requestsTo(GLOBEX, 'business-settings')).toHaveLength(0);

    await goTo('go to team');
    expect(await screen.findByText(/TEST-ONLY Globex owner/)).toBeOnTheScreen();
    expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();
    const afterSwitch = server.requests().slice(callsBeforeSwitch);
    expect(afterSwitch.length).toBeGreaterThan(0);
    expect(
      afterSwitch.every(({ url }) => url.pathname.startsWith(`/api/workspaces/${GLOBEX}/`))
    ).toBe(true);

    await goTo('switch to Acme');
    expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
    expect(screen.queryByText(/TEST-ONLY Globex owner/)).toBeNull();
    await goTo('go to business settings');
    expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
    expect(server.requestsTo(ACME, 'business-settings', 'GET')).toHaveLength(2);
  });

  describe('when authorisation is withdrawn under an open screen', () => {
    it('drops an unsaved settings draft on a revoked permission, and a restored one starts from the server, not the draft', async () => {
      goWeb();
      await openJourney('business-settings');
      await screen.findByDisplayValue('TEST-ONLY Business');
      await fireEvent.changeText(field('Business name'), 'Unsaved draft');
      await waitForProof();

      await act(async () => setWorkspaces(buildWorkspaces(TEAM_ONLY_PERMISSIONS)));
      expect(await screen.findByText(SETTINGS_COPY.denied)).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('Unsaved draft')).toBeNull();
      expect(cachedPrivateKeys()).toEqual([]);
      expect(server.requestsTo(ACME, 'business-settings')).toHaveLength(1);

      await act(async () => setWorkspaces(buildWorkspaces(OWNER_PERMISSIONS)));
      expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('Unsaved draft')).toBeNull();
      expect(server.requestsTo(ACME, 'business-settings', 'GET')).toHaveLength(2);
      expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(0);
    });

    it('replaces the roster with the denied state, and reads no more, when members.view is revoked', async () => {
      await openJourney('members');
      expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();

      await act(async () => setWorkspaces(buildWorkspaces([])));
      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();
      expect(cachedPrivateKeys()).toEqual([]);
      expect(server.requestsTo(ACME, 'members/management')).toHaveLength(1);
    });

    it('latches a real 403 on the team, refreshes the permission list, and leaves the other screens their own authorisation', async () => {
      queryClient.setQueryData(WORKSPACES_QUERY_KEY, buildWorkspaces(OWNER_PERMISSIONS));
      server.state.refusals[`${ACME}/members/management`] = { status: 403, code: 'forbidden' };
      await openJourney('members');

      expect(await screen.findByText(MEMBERS_COPY.deniedTitle)).toBeOnTheScreen();
      await waitFor(() =>
        expect(queryClient.getQueryState(WORKSPACES_QUERY_KEY)?.isInvalidated).toBe(true)
      );
      expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();

      // Business settings is its own authorisation visit and still loads.
      await goTo('go to business settings');
      expect(await screen.findByDisplayValue('TEST-ONLY Business')).toBeOnTheScreen();

      // A settings read refused as 404 (the member is gone) closes that screen the same way.
      server.state.refusals[`${ACME}/business-settings`] = {
        status: 404,
        code: 'workspace_not_found',
      };
      await goTo('go to account');
      await goTo('go to business settings');
      expect(await screen.findByText(SETTINGS_COPY.denied)).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('TEST-ONLY Business')).toBeNull();
    });
  });

  describe.each([
    ['a session that does not belong to its user', () => buildSession({ sessionUserId: 'user-2' })],
    ['a session being revalidated', () => buildSession({ isRefetching: true })],
    ['a session that failed to read', () => buildSession({ error: new Error('TEST-ONLY') })],
  ])('with %s', (_name, build) => {
    it.each(['business-settings', 'members'] as const)(
      'asks %s for nothing and shows nothing private until the session is settled, then reads once',
      async (route) => {
        mockSession = build();
        await openJourney(route);
        // Let the workspace selection settle, so only the session can be what holds the screen back.
        await act(async () => undefined);
        await act(async () => undefined);
        expect(server.requests()).toEqual([]);
        expect(screen.queryByDisplayValue('TEST-ONLY Business')).toBeNull();
        expect(screen.queryByText(/TEST-ONLY Acme owner/)).toBeNull();

        mockSession = buildSession();
        await goTo('refresh');
        expect(
          route === 'members'
            ? await screen.findByText(/TEST-ONLY Acme owner/)
            : await screen.findByDisplayValue('TEST-ONLY Business')
        ).toBeOnTheScreen();
        expect(server.requests()).toHaveLength(route === 'members' ? 2 : 1);
        if (route === 'members') {
          expect(server.requestsTo(ACME, 'write-capabilities', 'GET')).toHaveLength(1);
          expect(server.requestsTo(ACME, 'members/management', 'GET')).toHaveLength(1);
        }
      }
    );

    it('offers no email form and calls no account endpoint on the account screen', async () => {
      mockSession = build();
      await openJourney('account-settings');
      await act(async () => undefined);
      expect(screen.queryByLabelText('Email address')).toBeNull();
      expect(server.requests()).toEqual([]);
    });
  });

  describe('saving', () => {
    beforeEach(goWeb);

    it('keeps saving paused after a lost answer, sends the change once, and shows what the server holds only after a reload', async () => {
      server.state.patchMode = 'lost';
      await openJourney('business-settings');
      await screen.findByDisplayValue('TEST-ONLY Business');
      await fireEvent.changeText(field('Business name'), 'TEST-ONLY Renamed');
      await waitForProof();
      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.save }));

      expect(await screen.findByText(SETTINGS_COPY.unknownTitle)).toBeOnTheScreen();
      expect(screen.queryByText(SETTINGS_COPY.saved)).toBeNull();
      expect(screen.getByRole('button', { name: SETTINGS_COPY.save })).toBeDisabled();
      // The recovery control is a reachable button beside the banner, and a second Save press changes nothing.
      expect(screen.getByRole('button', { name: SETTINGS_COPY.conflictAction })).toBeEnabled();
      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.save }));
      expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(1);

      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.conflictAction }));
      expect(await screen.findByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(screen.queryByText(SETTINGS_COPY.unknownTitle)).toBeNull();
      expect(screen.getByRole('button', { name: SETTINGS_COPY.save })).toBeDisabled();
      expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(1);
      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Renamed' }]);
    });

    it('locks the fields while a save is in flight, and lets a late answer land on nothing once the seller has moved on', async () => {
      server.state.patchMode = 'hold';
      await openJourney('business-settings');
      await screen.findByDisplayValue('TEST-ONLY Business');
      await fireEvent.changeText(field('Business name'), 'TEST-ONLY Renamed');
      await waitForProof();
      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.save }));

      await waitFor(() =>
        expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(1)
      );
      expect(field('Business name')).toHaveProp('editable', false);
      expect(screen.getByRole('button', { name: SETTINGS_COPY.discard })).toBeDisabled();

      // The seller leaves for the team; the form is gone before the server answers.
      await goTo('go to team');
      expect(await screen.findByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
      await act(async () => server.state.held?.resolve());
      expect(screen.getByText(/TEST-ONLY Acme owner/)).toBeOnTheScreen();
      expect(screen.queryByText(SETTINGS_COPY.saved)).toBeNull();
      expect(screen.queryByText(SETTINGS_COPY.unknownTitle)).toBeNull();

      // Coming back after the answer is a new visit: it shows what the server holds and sends no second write.
      await goTo('go to business settings');
      expect(await screen.findByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(server.requestsTo(ACME, 'business-settings', 'PATCH')).toHaveLength(1);
      expect(server.requestsTo(ACME, 'business-settings', 'GET')).toHaveLength(2);
    });

    it('keeps the draft and offers a reload on a stale version, without overwriting what the server holds', async () => {
      await openJourney('business-settings');
      await screen.findByDisplayValue('TEST-ONLY Business');
      // Someone else saves first: the server's version moves on without this screen knowing.
      server.state.settings.name = 'TEST-ONLY Changed elsewhere';
      server.state.settings.version = versionAfter(50);
      await fireEvent.changeText(field('Business name'), 'TEST-ONLY My edit');
      await waitForProof();
      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.save }));

      expect(await screen.findByText(SETTINGS_COPY.conflictTitle)).toBeOnTheScreen();
      expect(screen.getByDisplayValue('TEST-ONLY My edit')).toBeOnTheScreen();
      expect(server.state.patches).toEqual([]);

      await fireEvent.press(screen.getByRole('button', { name: SETTINGS_COPY.conflictAction }));
      expect(await screen.findByDisplayValue('TEST-ONLY Changed elsewhere')).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('TEST-ONLY My edit')).toBeNull();
      expect(server.state.patches).toEqual([]);
    });
  });
});
