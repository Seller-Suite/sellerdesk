// Business profile edit over a typed synthetic transport: the real route, the real workspace provider, the real Hono RPC
// client around an in-process fake fetch whose bodies are checked by the shared contract schemas, and the real current-member
// capability proof (#164) with a synthetic Better Auth session atom and the query client's online state. Only the Better Auth
// session and the browser are stood in for. No network, provider, production or private customer data is used, and every
// "write" is a synthetic business-settings save. Wide and narrow runs prove that behaviour and accessibility props do not
// depend on the width (Jest does not compute layout classes); this is not a browser, device or screen-reader run.
import { ApiClientProvider, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  updateBusinessSettingsInputSchema,
  workspaceWriteCapabilitiesSchema,
  WorkspaceRole,
  type Permission,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useState, type PropsWithChildren } from 'react';
import { Dimensions } from 'react-native';

import BusinessSettingsRoute from '@/app/(workspace)/business-settings';

import { BUSINESS_SETTINGS_STRINGS as COPY } from '@/settings/constants';
import { WorkspaceProvider } from '@/shell/workspaceContext';

import { installFakeBrowser } from '../utils/fakeBrowser';
import { buildWindow } from '../utils/quickEditFixtures';
import { createMemoryStorage, createTestQueryClient } from '../utils/shellTestProviders';

// These pre-existing form/write tests exercise their explicitly synthetic route opening.
// The real native root, selection, navigation and connection proof is covered separately.
jest.mock('@/inbox/received/actionOpening', () => {
  const opening = { isCurrent: () => true, signal: new AbortController().signal };
  return { useInboxActionOpening: () => ({ opening, localOpening: opening }) };
});

type Session = {
  data: {
    user: { id: string; name: string; email: string; emailVerified: boolean };
    session: { id: string; userId: string };
  } | null;
  isPending: boolean;
  isRefetching: boolean;
  error: unknown;
};
const buildSession = (sessionId = 'session-1'): Session => ({
  data: {
    user: { id: 'user-1', name: 'Asha Rao', email: 'current@example.com', emailVerified: true },
    session: { id: sessionId, userId: 'user-1' },
  },
  isPending: false,
  isRefetching: false,
  error: null,
});
// The hook renders from this snapshot, while the atom is what an actual auth event changes first.
let mockSession: Session;
let mockAtomSession: Session;
const mockAtomListeners = new Set<() => void>();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: {
      atoms: {
        session: {
          get: () => mockAtomSession,
          listen: (listener: () => void) => {
            mockAtomListeners.add(listener);
            return () => mockAtomListeners.delete(listener);
          },
        },
      },
    },
  },
}));

/** Publishes an actual auth event on the live session atom, before any component re-renders. */
function publishAtomSession(next: Session) {
  mockAtomSession = next;
  for (const listener of [...mockAtomListeners]) listener();
}

/** Builds a valid v4 UUID from a small number so fixtures stay readable and contract-valid. */
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ACME = uuid(1);
const MEMBER = uuid(41);
const OWNER_PERMISSIONS: Permission[] = ['workspace.settings', 'members.view'];
const WORKSPACES: readonly WorkspaceListItem[] = [
  {
    id: ACME,
    name: 'Acme',
    timezone: 'Asia/Kolkata',
    role: WorkspaceRole.OWNER,
    permissions: OWNER_PERMISSIONS,
  },
];
const versionAfter = (writes: number) =>
  new Date(Date.UTC(2026, 11, 30, 10, 15, 30, 123 + writes)).toISOString();

/** How the synthetic server answers the next current-member proof read. */
type ProofMode =
  | { kind: 'ok'; memberId?: string; permissions?: Permission[] }
  | { kind: 'status'; status: number; code: string }
  | { kind: 'network' };
type PatchMode = 'ok' | 'lost' | 'hold';

/** The synthetic server: one settings row, scripted proof and write behaviour, and a log of every request. */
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
    actorMemberId: MEMBER,
    writes: 0,
    patches: [] as Record<string, unknown>[],
    patchMode: 'ok' as PatchMode,
    held: undefined as { release: () => void } | undefined,
    proof: [] as ProofMode[],
    unexpected: [] as string[],
  };
  const refusal = (status: number, code: string) =>
    Response.json({ error: { code, message: 'TEST-ONLY refusal' } }, { status });
  const settingsResponse = () =>
    Response.json(
      businessSettingsResponseSchema.parse({
        settings: { ...state.settings },
        actorMemberId: state.actorMemberId,
      })
    );
  function applyPatch(body: unknown): Response {
    const { expectedVersion, expectedMemberId, ...changes } =
      updateBusinessSettingsInputSchema.parse(body);
    if (expectedMemberId !== state.actorMemberId) return refusal(404, 'workspace_not_found');
    if (expectedVersion !== state.settings.version)
      return refusal(409, 'settings_version_conflict');
    state.writes += 1;
    state.patches.push(changes);
    Object.assign(state.settings, changes, { version: versionAfter(state.writes) });
    return settingsResponse();
  }
  /** Answers one current-member proof read from the script; the last scripted answer repeats. */
  function proofResponse(): Response | Promise<Response> {
    const mode = state.proof.length > 1 ? state.proof.shift()! : (state.proof[0] ?? { kind: 'ok' });
    if (mode.kind === 'status') return refusal(mode.status, mode.code);
    if (mode.kind === 'network') return Promise.reject(new TypeError('Network request failed'));
    return Response.json(
      workspaceWriteCapabilitiesSchema.parse({
        workspaceId: ACME,
        memberId: mode.memberId ?? MEMBER,
        currency: 'INR',
        permissions: mode.permissions ?? OWNER_PERMISSIONS,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
  }
  function serve(url: URL, init?: RequestInit): Response | Promise<Response> {
    const [, api, workspaces, workspaceId = '', ...rest] = url.pathname.split('/');
    const route = rest.join('/');
    const method = init?.method ?? 'GET';
    if (api === 'api' && workspaces === 'workspaces' && workspaceId === ACME) {
      if (route === 'business-settings' && method === 'GET') return settingsResponse();
      if (route === 'business-settings' && method === 'PATCH') {
        const body: unknown = JSON.parse(String(init?.body));
        if (state.patchMode === 'ok') return applyPatch(body);
        if (state.patchMode === 'lost') {
          applyPatch(body);
          return Promise.reject(new TypeError('Network request failed'));
        }
        return new Promise<Response>((resolve) => {
          state.held = { release: () => resolve(applyPatch(body)) };
        });
      }
      if (route === 'write-capabilities' && method === 'GET') return proofResponse();
    }
    state.unexpected.push(`${method} ${url.pathname}`);
    return refusal(404, 'not_found');
  }
  const fetchMock = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async (input, init) => serve(new URL(String(input)), init)
  );
  const transport = createApiClient('http://api.test', { fetch: fetchMock });
  const requests = () =>
    fetchMock.mock.calls.map(([input, init]) => ({
      route: new URL(String(input)).pathname.replace(`/api/workspaces/${ACME}/`, ''),
      method: init?.method ?? 'GET',
      cache: init?.cache,
    }));
  const count = (route: string, method = 'GET') =>
    requests().filter((request) => request.route === route && request.method === method).length;
  return { state, fetchMock, transport, requests, count };
}
type Server = ReturnType<typeof createServer>;

let server: Server;
let queryClient: QueryClient;
let browser: ReturnType<typeof installFakeBrowser> | undefined;
const originalWindow = (globalThis as { window?: unknown }).window;

/** Runs the rest of a test as a browser: editing is offered on web only, since nothing proves a device's connection. */
function goWeb() {
  browser = installFakeBrowser();
  (globalThis as { window?: unknown }).window = {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  };
}

/** The providers the route runs under in the app: theme, query client, typed transport and the real workspace provider. */
function SessionWrapper({ children }: PropsWithChildren) {
  const [storage] = useState(() => createMemoryStorage().storage);
  const [themeStorage] = useState(() => ({ read: () => 'light' as const, write: jest.fn() }));
  return (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={server.transport}>
          <WorkspaceProvider storage={storage} userId="user-1" workspaces={WORKSPACES}>
            {children}
          </WorkspaceProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
}

const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`));
const saveButton = () => screen.getByRole('button', { name: COPY.save });
const openForm = async () => {
  await render(<BusinessSettingsRoute />, { wrapper: SessionWrapper });
  return screen.findByDisplayValue('TEST-ONLY Business');
};
/** Types a first edit and waits for the current-member proof it asks for, so Save is offered. */
async function editName(text: string) {
  await fireEvent.changeText(field('Business name'), text);
  await waitFor(() => expect(saveButton()).toBeEnabled());
}
/** Waits until a request to the route has been sent. */
const waitForRequest = (route: string, method: string) =>
  waitFor(() => expect(server.count(route, method)).toBeGreaterThan(0));

const windowBefore = Dimensions.get('window');
const screenBefore = Dimensions.get('screen');
beforeEach(() => {
  jest.clearAllMocks();
  mockSession = buildSession();
  mockAtomSession = mockSession;
  mockAtomListeners.clear();
  onlineManager.setOnline(true);
  browser = undefined;
  server = createServer();
  queryClient = createTestQueryClient();
});
afterEach(async () => {
  await act(async () => queryClient.clear());
  browser?.restore();
  (globalThis as { window?: unknown }).window = originalWindow;
  onlineManager.setOnline(true);
  // Nothing outside the synthetic server was reached, and nothing but synthetic business-settings saves was written.
  expect(server.state.unexpected).toEqual([]);
  expect(server.requests().filter(({ method }) => method !== 'GET' && method !== 'PATCH')).toEqual(
    []
  );
});
afterAll(() => Dimensions.set({ window: windowBefore, screen: screenBefore }));

describe.each([
  ['wide', 1280],
  ['narrow', 390],
])('Business profile edit over the typed transport, %s layout (%ipx)', (_layout, width) => {
  beforeEach(() => Dimensions.set(buildWindow(width)));

  describe('on the web', () => {
    beforeEach(goWeb);

    it('asks for no proof while the profile is only viewed, then reads the current member once after the first edit', async () => {
      await openForm();
      await act(async () => undefined);
      expect(server.requests().map(({ route }) => route)).toEqual(['business-settings']);
      expect(saveButton()).toBeDisabled();

      await editName('TEST-ONLY Renamed');
      expect(server.count('write-capabilities')).toBe(1);
      expect(server.requests().every(({ cache }) => cache === 'no-store')).toBe(true);
    });

    it('saves the reviewed draft once, after a fresh proof, with the loaded version', async () => {
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.saved)).toBeOnTheScreen();

      // The first edit's read, then a fresh read right before the request, then exactly one write.
      expect(server.requests().map(({ route, method }) => `${method} ${route}`)).toEqual([
        'GET business-settings',
        'GET write-capabilities',
        'GET write-capabilities',
        'PATCH business-settings',
      ]);
      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Renamed' }]);
      expect(field('Business name')).toHaveProp('value', 'TEST-ONLY Renamed');
    });

    it('sends nothing and offers no Save while the device is offline, and offers it again when the connection returns', async () => {
      await openForm();
      await editName('TEST-ONLY Renamed');
      await act(async () => onlineManager.setOnline(false));
      expect(await screen.findByText(COPY.accessUnconfirmed)).toBeOnTheScreen();
      expect(saveButton()).toBeDisabled();
      await fireEvent.press(saveButton());
      expect(server.count('business-settings', 'PATCH')).toBe(0);
      expect(screen.getByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();

      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(saveButton()).toBeEnabled());
      expect(screen.queryByText(COPY.accessUnconfirmed)).toBeNull();
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.saved)).toBeOnTheScreen();
      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Renamed' }]);
    });

    it('sends nothing when the proof read before the request cannot be had, keeps the draft, and says so', async () => {
      await openForm();
      await editName('TEST-ONLY Renamed');
      server.state.proof = [{ kind: 'network' }];
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.notSentAccess)).toBeOnTheScreen();
      expect(server.count('business-settings', 'PATCH')).toBe(0);
      expect(screen.getByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(screen.queryByText(COPY.unknownTitle)).toBeNull();
    });

    it('closes the form and shows the denied state, with no write, when the proof read is refused', async () => {
      await openForm();
      await editName('TEST-ONLY Renamed');
      server.state.proof = [{ kind: 'status', status: 403, code: 'forbidden' }];
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.denied)).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('TEST-ONLY Renamed')).toBeNull();
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      expect(server.count('business-settings', 'PATCH')).toBe(0);
    });

    it.each<[string, ProofMode]>([
      ['a different member', { kind: 'ok', memberId: uuid(99) }],
      ['a different permission set', { kind: 'ok', permissions: ['members.view'] }],
    ])('treats %s as no proof and sends nothing', async (_name, answer) => {
      await openForm();
      await editName('TEST-ONLY Renamed');
      server.state.proof = [answer];
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.notSentAccess)).toBeOnTheScreen();
      expect(server.count('business-settings', 'PATCH')).toBe(0);
      expect(screen.getByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
    });

    it('does not let a replacement member inherit the initial profile draft', async () => {
      await openForm();
      server.state.proof = [{ kind: 'ok', memberId: uuid(99) }];
      await fireEvent.changeText(field('Business name'), 'Replacement must not save this draft');
      expect(await screen.findByText(COPY.denied)).toBeOnTheScreen();
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      expect(server.count('business-settings', 'PATCH')).toBe(0);
    });

    it('sends the original actor assertion and refuses a replaced membership before the server applies the PATCH', async () => {
      server.state.patchMode = 'hold';
      await openForm();
      await editName('TEST-ONLY Must not apply');
      await fireEvent.press(saveButton());
      await waitForRequest('business-settings', 'PATCH');
      server.state.actorMemberId = uuid(99);
      await act(async () => server.state.held?.release());
      expect(await screen.findByText(COPY.denied)).toBeOnTheScreen();
      expect(server.state.patches).toEqual([]);
      expect(screen.queryByText(COPY.saved)).toBeNull();
    });

    it('never reconciles an uncertain write using a settings response attested to a replacement member', async () => {
      server.state.patchMode = 'lost';
      await openForm();
      await editName('TEST-ONLY Original member');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      // The last capability still names original member A; by the subsequent GET the actor is B.
      server.state.actorMemberId = uuid(99);
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      expect(await screen.findByText(COPY.denied)).toBeOnTheScreen();
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Original member' }]);
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });

    it('shows nothing of an answer whose proof was retired after the request left, pauses saving, and lifts the pause only after a fresh proof and read', async () => {
      server.state.patchMode = 'hold';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      await waitForRequest('business-settings', 'PATCH');
      expect(field('Business name')).toHaveProp('editable', false);

      // The session ends at the auth store before the form re-renders; then the held answer arrives.
      await act(async () => publishAtomSession({ ...buildSession(), data: null }));
      await act(async () => server.state.held?.release());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(screen.queryByText(COPY.saved)).toBeNull();
      expect(saveButton()).toBeDisabled();

      // Reloading needs fresh authorized evidence: with the session gone it asks for nothing and says why.
      const settingsReads = server.count('business-settings', 'GET');
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      expect(await screen.findByText(COPY.reloadNotConfirmed)).toBeOnTheScreen();
      expect(server.count('business-settings', 'GET')).toBe(settingsReads);
      expect(screen.getByText(COPY.unknownTitle)).toBeOnTheScreen();

      // The session is back: a fresh proof, then the latest settings, lift the pause with what the server holds.
      await act(async () => publishAtomSession(mockSession));
      await waitFor(() => expect(screen.queryByText(COPY.accessChecking)).toBeNull());
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      await waitFor(() => expect(screen.queryByText(COPY.unknownTitle)).toBeNull());
      expect(screen.getByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(server.count('business-settings', 'PATCH')).toBe(1);
      expect(server.count('business-settings', 'GET')).toBeGreaterThan(settingsReads);
    });

    it('keeps saving paused after a lost answer, never writes twice, and reconciles only with fresh evidence', async () => {
      server.state.patchMode = 'lost';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(saveButton()).toBeDisabled();
      await fireEvent.press(saveButton());
      expect(server.count('business-settings', 'PATCH')).toBe(1);

      const proofReads = server.count('write-capabilities');
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      expect(await screen.findByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(server.count('write-capabilities')).toBeGreaterThan(proofReads);
      expect(screen.queryByText(COPY.unknownTitle)).toBeNull();
      expect(server.state.patches).toEqual([{ name: 'TEST-ONLY Renamed' }]);
    });

    it('keeps the draft on a stale version, and offers the reload only against a fresh proof', async () => {
      await openForm();
      server.state.settings.name = 'TEST-ONLY Changed elsewhere';
      server.state.settings.version = versionAfter(50);
      await editName('TEST-ONLY My edit');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.conflictTitle)).toBeOnTheScreen();
      expect(screen.getByDisplayValue('TEST-ONLY My edit')).toBeOnTheScreen();
      expect(server.state.patches).toEqual([]);

      // Offline: no proof, so the reload asks the server for nothing and keeps the draft.
      await act(async () => onlineManager.setOnline(false));
      const settingsReads = server.count('business-settings', 'GET');
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      expect(await screen.findByText(COPY.reloadNotConfirmed)).toBeOnTheScreen();
      expect(server.count('business-settings', 'GET')).toBe(settingsReads);
      expect(screen.getByDisplayValue('TEST-ONLY My edit')).toBeOnTheScreen();

      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(screen.queryByText(COPY.accessChecking)).toBeNull());
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      expect(await screen.findByDisplayValue('TEST-ONLY Changed elsewhere')).toBeOnTheScreen();
      expect(screen.queryByDisplayValue('TEST-ONLY My edit')).toBeNull();
      expect(server.state.patches).toEqual([]);
    });

    it('can still reconcile a paused save after a session refetch hid the view and it came back, with no further edit', async () => {
      server.state.patchMode = 'lost';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();

      // The session revalidates: the view and its draft are hidden, but the visit's pause is not lifted.
      mockSession = { ...buildSession(), isRefetching: true };
      await screen.rerender(<BusinessSettingsRoute />);
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      const proofReads = server.count('write-capabilities');
      mockSession = buildSession();
      await screen.rerender(<BusinessSettingsRoute />);
      expect(await screen.findByDisplayValue('TEST-ONLY Renamed')).toBeOnTheScreen();
      expect(screen.getByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(saveButton()).toBeDisabled();

      // The proof is asked for again on its own, so Load latest works without a spurious edit.
      await waitFor(() => expect(server.count('write-capabilities')).toBeGreaterThan(proofReads));
      await act(async () => undefined);
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      await waitFor(() => expect(screen.queryByText(COPY.unknownTitle)).toBeNull());
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });

    it('keeps the unknown write pause across a temporary null session during the same sign-in', async () => {
      server.state.patchMode = 'lost';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();

      mockSession = { ...buildSession(), data: null, isRefetching: true };
      await act(async () => publishAtomSession(mockSession));
      await screen.rerender(<BusinessSettingsRoute />);
      expect(screen.queryByLabelText(/^Business name/)).toBeNull();
      mockSession = buildSession();
      await act(async () => publishAtomSession(mockSession));
      await screen.rerender(<BusinessSettingsRoute />);
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(saveButton()).toBeDisabled();
      await fireEvent.press(screen.getByRole('button', { name: COPY.conflictAction }));
      await waitFor(() => expect(screen.queryByText(COPY.unknownTitle)).toBeNull());
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });

    it('shows nothing of an answer that arrives while the device is offline, and pauses saving', async () => {
      server.state.patchMode = 'hold';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      await waitForRequest('business-settings', 'PATCH');
      await act(async () => onlineManager.setOnline(false));
      await act(async () => server.state.held?.release());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(screen.queryByText(COPY.saved)).toBeNull();
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });

    it('rejects an answer after a brief offline blip even when a newer proof for the same member has settled', async () => {
      server.state.patchMode = 'hold';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      await waitForRequest('business-settings', 'PATCH');
      const proofReads = server.count('write-capabilities');
      await act(async () => onlineManager.setOnline(false));
      await act(async () => onlineManager.setOnline(true));
      await waitFor(() => expect(server.count('write-capabilities')).toBeGreaterThan(proofReads));
      await act(async () => undefined);
      await act(async () => server.state.held?.release());
      expect(await screen.findByText(COPY.unknownTitle)).toBeOnTheScreen();
      expect(screen.queryByText(COPY.saved)).toBeNull();
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });

    it('never sends a second request when Save is pressed again while the first is held', async () => {
      server.state.patchMode = 'hold';
      await openForm();
      await editName('TEST-ONLY Renamed');
      await fireEvent.press(saveButton());
      const saving = () => screen.getByRole('button', { name: COPY.saving });
      await fireEvent.press(saving());
      await waitForRequest('business-settings', 'PATCH');
      await fireEvent.press(saving());
      expect(saving()).toBeDisabled();
      expect(server.count('business-settings', 'PATCH')).toBe(1);
      await act(async () => server.state.held?.release());
      expect(await screen.findByText(COPY.saved)).toBeOnTheScreen();
      expect(server.count('business-settings', 'PATCH')).toBe(1);
    });
  });

  describe('on a device with no proof of connectivity', () => {
    it('shows the saved profile read-only with a plain notice, and asks for no proof and sends no write', async () => {
      await openForm();
      expect(screen.getByText(COPY.editUnavailableDevice)).toBeOnTheScreen();
      expect(field('Business name')).toHaveProp('editable', false);
      await fireEvent.changeText(field('Business name'), 'TEST-ONLY Renamed');
      expect(screen.queryByDisplayValue('TEST-ONLY Renamed')).toBeNull();
      expect(saveButton()).toBeDisabled();
      await act(async () => undefined);
      expect(server.requests().map(({ route }) => route)).toEqual(['business-settings']);
    });
  });
});
