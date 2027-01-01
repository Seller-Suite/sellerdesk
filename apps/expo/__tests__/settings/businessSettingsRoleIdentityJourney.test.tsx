// Business identity journey for each exact workspace role (owner, admin, moderator, agent): the real route, the real workspace
// provider and the real Hono RPC client over an in-process synthetic fetch. It proves the role-to-screen binding (the screen gates
// on the permissions the shared role matrix grants, never on a role name) and that a saved workspace name reaches the workspace
// list that the shell reads, while a refused or conflicting save does not. Only the Better Auth session and the browser are
// stood in for. No network, provider, production or private customer data is used; every write is a synthetic save.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  permissionsForRole,
  updateBusinessSettingsInputSchema,
  workspaceWriteCapabilitiesSchema,
  WorkspaceRole,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';

import BusinessSettingsRoute from '@/app/(workspace)/business-settings';

import { BUSINESS_SETTINGS_STRINGS as COPY } from '@/settings/constants';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { installFakeBrowser } from '../utils/fakeBrowser';
import { createMemoryStorage, createTestQueryClient } from '../utils/shellTestProviders';

const mockNavigation = { isFocused: () => true, addListener: () => () => undefined };
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));

const mockSession = {
  data: {
    user: { id: 'user-1', name: 'Asha Rao', email: 'current@example.com', emailVerified: true },
    session: { id: 'session-1', userId: 'user-1' },
  },
  isPending: false,
  isRefetching: false,
  error: null,
};
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));

/** Builds a valid v4 UUID from a small number so fixtures stay readable and contract-valid. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const WORKSPACE_ID = uuid(1);
const MEMBER_ID = uuid(41);
const WORKSPACES_KEY = [...WORKSPACES_QUERY_KEY, 'user-1'];
const versionAfter = (writes: number) =>
  new Date(Date.UTC(2026, 11, 30, 10, 15, 30, 123 + writes)).toISOString();
const ROLES = [
  [WorkspaceRole.OWNER, true],
  [WorkspaceRole.ADMIN, true],
  [WorkspaceRole.MODERATOR, false],
  [WorkspaceRole.AGENT, false],
] as const;

/** Builds the workspace list entry a member of the given role would receive from the API. */
function workspaceFor(role: WorkspaceRole): WorkspaceListItem {
  return {
    id: WORKSPACE_ID,
    name: 'TEST-ONLY Business',
    timezone: 'Asia/Kolkata',
    role,
    permissions: permissionsForRole(role),
  };
}

/** The synthetic server: one settings row for the member's role, an optional stale-version answer, and a request log. */
function createServer(role: WorkspaceRole) {
  const state = {
    settings: {
      workspaceId: WORKSPACE_ID,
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
    unexpected: [] as string[],
  };
  const refusal = (status: number, code: string) =>
    Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });
  const settingsResponse = () =>
    Response.json(
      businessSettingsResponseSchema.parse({
        settings: { ...state.settings },
        actorMemberId: MEMBER_ID,
      })
    );
  function applyPatch(body: unknown): Response {
    const { expectedVersion, expectedMemberId, ...changes } =
      updateBusinessSettingsInputSchema.parse(body);
    if (expectedMemberId !== MEMBER_ID) return refusal(404, 'workspace_not_found');
    if (expectedVersion !== state.settings.version)
      return refusal(409, 'settings_version_conflict');
    state.writes += 1;
    state.patches.push(changes);
    Object.assign(state.settings, changes, { version: versionAfter(state.writes) });
    return settingsResponse();
  }
  function serve(url: URL, init?: RequestInit): Response {
    const [, api, workspaces, workspaceId = '', ...rest] = url.pathname.split('/');
    const route = rest.join('/');
    const method = init?.method ?? 'GET';
    if (api === 'api' && workspaces === 'workspaces' && workspaceId === WORKSPACE_ID) {
      if (route === 'business-settings' && method === 'GET') return settingsResponse();
      if (route === 'business-settings' && method === 'PATCH') {
        return applyPatch(JSON.parse(String(init?.body)));
      }
      if (route === 'write-capabilities' && method === 'GET') {
        return Response.json(
          workspaceWriteCapabilitiesSchema.parse({
            workspaceId: WORKSPACE_ID,
            memberId: MEMBER_ID,
            currency: 'INR',
            permissions: permissionsForRole(role),
            canCreateOrder: false,
            canCreateProduct: false,
            canAdjustStock: false,
          })
        );
      }
    }
    state.unexpected.push(`${method} ${url.pathname}`);
    return refusal(404, 'not_found');
  }
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => serve(new URL(String(input)), init)
  );
  const transport = createApiClient('http://api.test', { fetch: fetchMock });
  const routes = () =>
    fetchMock.mock.calls.map(
      ([input, init]) =>
        `${init?.method ?? 'GET'} ${new URL(String(input)).pathname.replace(`/api/workspaces/${WORKSPACE_ID}/`, '')}`
    );
  return { state, fetchMock, transport, routes };
}
type Server = ReturnType<typeof createServer>;

let server: Server;
let queryClient: QueryClient;
let role: WorkspaceRole;
let browser: ReturnType<typeof installFakeBrowser>;
let root: ReturnType<typeof createRootSessionProofFixture>;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
const originalWindow = (globalThis as { window?: unknown }).window;

/** The providers the route runs under in the app: theme, query client, typed transport and the real workspace provider. */
function Wrapper({ children }: PropsWithChildren) {
  const [storage] = useState(() => createMemoryStorage().storage);
  const [themeStorage] = useState(() => ({ read: () => 'light' as const, write: jest.fn() }));
  return (
    <root.Wrapper>
      <ThemeModeProvider storage={themeStorage}>
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={server.transport}>
            <WorkspaceSelectionHostProvider sessionId="session-1" client={server.transport}>
              <WorkspaceProvider
                storage={storage}
                userId="user-1"
                workspaces={[workspaceFor(role)]}
              >
                {children}
              </WorkspaceProvider>
            </WorkspaceSelectionHostProvider>
          </ApiClientProvider>
        </QueryClientProvider>
      </ThemeModeProvider>
    </root.Wrapper>
  );
}

const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`));
const saveButton = () => screen.getByRole('button', { name: COPY.save });

/** Starts a journey as the given role, as a browser (editing is offered on web only), with a cached workspace list to refresh. */
function startAs(memberRole: WorkspaceRole) {
  role = memberRole;
  server = createServer(memberRole);
  queryClient = createTestQueryClient();
  queryClient.setQueryData(WORKSPACES_KEY, [workspaceFor(memberRole)]);
  root = createRootSessionProofFixture(() => mockSession);
  browser = installFakeBrowser();
  Object.defineProperties(document, {
    visibilityState: { value: 'visible' },
    hasFocus: { value: () => true },
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
  (globalThis as { window?: unknown }).window = {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
}

/** Renders the real route and waits for the form. */
async function openForm() {
  await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
  return screen.findByDisplayValue('TEST-ONLY Business');
}

/** Types a first edit and waits for the current-member proof it asks for, so Save is offered. */
async function editName(text: string) {
  await fireEvent.changeText(field('Business name'), text);
  await waitFor(() => expect(saveButton()).toBeEnabled());
}

beforeEach(() => {
  jest.clearAllMocks();
  onlineManager.setOnline(true);
});
afterEach(async () => {
  await act(async () => queryClient.clear());
  browser.restore();
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else Reflect.deleteProperty(globalThis, 'navigator');
  (globalThis as { window?: unknown }).window = originalWindow;
  // Nothing outside the synthetic server was reached.
  expect(server.state.unexpected).toEqual([]);
});

describe.each(ROLES)('business identity as %s', (memberRole, mayManage) => {
  if (mayManage) {
    it('reads the identity, keeps country and currency read-only, and saves only the changed name', async () => {
      startAs(memberRole);
      await openForm();
      expect(screen.getByText(COPY.lockedBody)).toBeOnTheScreen();
      expect(screen.getByLabelText(new RegExp(`^${COPY.currency}`)).props.value).toContain('(INR)');

      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.saved)).toBeOnTheScreen();

      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Renamed' }]);
      expect(server.state.settings).toMatchObject({ country: 'IN', currency: 'INR' });
      // The write happened, so the workspace list the shell shows the name from is marked for refresh.
      expect(queryClient.getQueryState(WORKSPACES_KEY)?.isInvalidated).toBe(true);
    });
  } else {
    it('is denied before any request leaves and never reads the tax ID or company email', async () => {
      startAs(memberRole);
      await render(<BusinessSettingsRoute />, { wrapper: Wrapper });
      expect(screen.getByRole('alert')).toHaveTextContent(COPY.denied);
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      expect(server.fetchMock).not.toHaveBeenCalled();
      expect(queryClient.getQueryState(WORKSPACES_KEY)?.isInvalidated).toBe(false);
    });
  }
});

describe('a save that does not write', () => {
  it('does not refresh the workspace list when the version is stale, and keeps the draft', async () => {
    startAs(WorkspaceRole.ADMIN);
    await openForm();
    server.state.settings.name = 'TEST-ONLY Changed elsewhere';
    server.state.settings.version = versionAfter(50);
    await editName('TEST-ONLY My edit');
    await fireEvent.press(saveButton());

    expect(await screen.findByText(COPY.conflictTitle)).toBeOnTheScreen();
    expect(screen.getByDisplayValue('TEST-ONLY My edit')).toBeOnTheScreen();
    expect(server.state.patches).toEqual([]);
    expect(queryClient.getQueryState(WORKSPACES_KEY)?.isInvalidated).toBe(false);
  });

  it('shows nothing to save and sends no write for an unchanged profile', async () => {
    startAs(WorkspaceRole.OWNER);
    await openForm();
    await act(async () => undefined);
    expect(saveButton()).toBeDisabled();
    expect(server.routes()).toEqual(['GET business-settings']);
    expect(queryClient.getQueryState(WORKSPACES_KEY)?.isInvalidated).toBe(false);
  });
});

it('keeps an existing web edit draft through connection loss without admitting any read or save while offline', async () => {
  startAs(WorkspaceRole.OWNER);
  await openForm();
  await editName('Synthetic unsaved offline draft');
  const before = server.routes().length;
  await act(async () => onlineManager.setOnline(false));
  expect(screen.getByDisplayValue('Synthetic unsaved offline draft')).toBeOnTheScreen();
  expect(saveButton()).toBeDisabled();
  await act(async () => undefined);
  expect(server.routes()).toHaveLength(before);
  expect(server.state.patches).toEqual([]);
  await act(async () => onlineManager.setOnline(true));
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(screen.getByDisplayValue('Synthetic unsaved offline draft')).toBeOnTheScreen();
  expect(server.state.patches).toEqual([]);
});
