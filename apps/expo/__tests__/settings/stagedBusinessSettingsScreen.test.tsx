import { ApiClientProvider, ApiError, createApiClient } from '@repo/api-client';
import {
  businessSettingsResponseSchema,
  workspaceWriteCapabilitiesSchema,
  permissionsForRole,
  WorkspaceRole,
  type WorkspaceListItem,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect, useState, type PropsWithChildren } from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';

import BusinessSettingsRoute from '@/app/(workspace)/business-settings';
import type { StagedBusinessSettingsEditor } from '@/settings/stagedBusinessSettingsWriter';
import { QueryProvider } from '@/providers/queryProvider';
import type { ConnectivityPort, ConnectivityReading } from '@/providers/types';
import { useWorkspaceContext, WorkspaceProvider } from '@/shell/workspaceContext';
import { WorkspaceSelectionHostProvider } from '@/shell/workspaceSelectionHost';

import { installFakeBrowser } from '../utils/fakeBrowser';
import { createRootSessionProofFixture } from '../utils/rootSessionProofFixture';
import { createMemoryStorage } from '../utils/shellTestProviders';

const workspaceId = '00000000-0000-4000-8000-000000000031';
const memberId = '00000000-0000-4000-8000-000000000032';
const otherWorkspaceId = '00000000-0000-4000-8000-000000000033';
const userId = 'private-synthetic-user';
const sessionId = 'private-synthetic-session';
const privateName = 'Synthetic Private Business Name';
const initialSession = () => ({
  data: {
    user: {
      id: userId,
      name: 'Synthetic Person',
      email: 'fixture@example.test',
      emailVerified: true,
    },
    session: { id: sessionId, userId },
  },
  isPending: false,
  isRefetching: false,
  error: null,
});
let mockSession = initialSession();
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => mockSession,
    $store: { atoms: { session: { get: () => mockSession, listen: () => () => undefined } } },
  },
}));
let mockFocused = true;
const mockFocusListeners = { focus: new Set<() => void>(), blur: new Set<() => void>() };
const mockNavigation = {
  isFocused: () => mockFocused,
  addListener(event: 'focus' | 'blur', listener: () => void) {
    mockFocusListeners[event].add(listener);
    return () => mockFocusListeners[event].delete(listener);
  },
};
jest.mock('expo-router', () => ({ useNavigation: () => mockNavigation }));
function focus(next: boolean) {
  mockFocused = next;
  [...mockFocusListeners[next ? 'focus' : 'blur']].forEach((listener) => listener());
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
const online = { isConnected: true, isServiceReachable: true };
let appListeners = new Set<(state: AppStateStatus) => void>();
beforeEach(() => {
  mockSession = initialSession();
  mockFocused = true;
  mockFocusListeners.focus.clear();
  mockFocusListeners.blur.clear();
  jest.replaceProperty(Platform, 'OS', 'android');
  AppState.currentState = 'active';
  appListeners = new Set();
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((
    _type: string,
    listener: (state: AppStateStatus) => void
  ) => {
    appListeners.add(listener);
    return {
      remove: () => {
        appListeners.delete(listener);
      },
    };
  }) as typeof AppState.addEventListener);
  onlineManager.setOnline(true);
});
afterEach(() => {
  jest.restoreAllMocks();
  onlineManager.setOnline(true);
  AppState.currentState = 'active';
});

function fixture({
  withPort = true,
  cookie,
  holdFirstResponse = false,
  stagedEdit,
  holdFreshProof = false,
  wrongMember = false,
}: {
  withPort?: boolean;
  cookie?: () => string | Promise<string>;
  holdFirstResponse?: boolean;
  stagedEdit?: StagedBusinessSettingsEditor;
  holdFreshProof?: boolean;
  wrongMember?: boolean;
} = {}) {
  const role = WorkspaceRole.OWNER;
  const permissions = permissionsForRole(role);
  const workspaces: WorkspaceListItem[] = [
    { id: workspaceId, name: 'Synthetic Business', timezone: 'Asia/Kolkata', role, permissions },
  ];
  workspaces.push({ ...workspaces[0]!, id: otherWorkspaceId, name: 'Other synthetic Business' });
  let network: ConnectivityReading = online;
  const networkListeners = new Set<(next: ConnectivityReading) => void>();
  const connectivity: ConnectivityPort = {
    fetch: async () => network,
    subscribe(listener) {
      networkListeners.add(listener);
      return () => {
        networkListeners.delete(listener);
      };
    },
  };
  const held = deferred<Response>();
  const receipt = () =>
    businessSettingsResponseSchema.parse({
      settings: {
        workspaceId,
        name: privateName,
        timezone: 'Asia/Kolkata',
        category: 'Fashion',
        country: 'IN',
        currency: 'INR',
        description: null,
        websiteUrl: null,
        taxId: null,
        companyEmail: 'private@example.test',
        version: '2026-12-30T10:15:30.123Z',
        lockedFields: ['country', 'currency'],
        readiness: {
          orderCurrencySupported: true,
          taxIdProvided: false,
          companyEmailProvided: true,
        },
      },
      actorMemberId: memberId,
    });
  const get = () => Response.json(receipt());
  const fresh = deferred<Response>();
  const capability = () =>
    Response.json(
      workspaceWriteCapabilitiesSchema.parse({
        workspaceId,
        memberId: wrongMember ? otherWorkspaceId : memberId,
        currency: 'INR',
        permissions,
        canCreateOrder: false,
        canCreateProduct: false,
        canAdjustStock: false,
      })
    );
  let reads = 0,
    proofs = 0;
  const fetchMock = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'GET' && String(input).endsWith('/write-capabilities')) {
      proofs++;
      return holdFreshProof && proofs === 2 ? fresh.promise : capability();
    }
    if (init?.method !== 'GET' || !String(input).endsWith('/business-settings'))
      throw new Error('Unexpected request in read-only native test');
    reads++;
    return holdFirstResponse && reads === 1 ? held.promise : get();
  });
  const client = createApiClient('http://api.test', {
    fetch: fetchMock,
    auth: { usesBrowserCookies: false, getCookie: cookie ?? (() => 'session=synthetic') },
  });
  const root = createRootSessionProofFixture(() => mockSession);
  let cache: QueryClient | undefined;
  let updateEditor: ((value: StagedBusinessSettingsEditor | undefined) => void) | undefined;
  let select: ((id: string) => void) | undefined;
  function Host() {
    const [editor, setEditor] = useState(stagedEdit);
    const queryClient = useQueryClient();
    const { selectWorkspace } = useWorkspaceContext();
    useLayoutEffect(() => {
      updateEditor = setEditor;
      cache = queryClient;
      select = selectWorkspace;
    }, [queryClient, selectWorkspace]);
    return <BusinessSettingsRoute stagedEdit={editor} />;
  }
  function Wrapper({ children }: PropsWithChildren) {
    const [storage] = useState(() => createMemoryStorage().storage);
    return (
      <root.Wrapper>
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          <QueryProvider userId={userId} connectivity={withPort ? connectivity : undefined}>
            <ApiClientProvider client={client}>
              <WorkspaceSelectionHostProvider sessionId={sessionId} client={client}>
                <WorkspaceProvider storage={storage} userId={userId} workspaces={workspaces}>
                  {children}
                </WorkspaceProvider>
              </WorkspaceSelectionHostProvider>
            </ApiClientProvider>
          </QueryProvider>
        </ThemeModeProvider>
      </root.Wrapper>
    );
  }
  return {
    Host,
    Wrapper,
    fetchMock,
    held,
    get,
    updateEditor: (editor: StagedBusinessSettingsEditor | undefined) => updateEditor?.(editor),
    receipt,
    fresh,
    capability,
    notifySession: root.notify,
    selectWorkspace: (id: string) => select?.(id),
    queries: () => cache?.getQueryCache().findAll({ queryKey: ['business-settings'] }) ?? [],
    network(next: ConnectivityReading) {
      network = next;
      [...networkListeners].forEach((listener) => listener(next));
    },
  };
}
function mount(f: ReturnType<typeof fixture>) {
  return render(<f.Host />, { wrapper: f.Wrapper });
}

const newName = 'Updated business name';
const nextVersion = '2026-12-30T10:15:30.124Z';

function stagedFixture(
  opts: {
    holdFreshProof?: boolean;
    wrongMember?: boolean;
    withPort?: boolean;
    wrongAck?: boolean;
    held?: boolean;
  } = {}
) {
  let current = true;
  const answer = deferred<unknown>();
  const writer = jest.fn(
    async (command: Parameters<NonNullable<StagedBusinessSettingsEditor['writer']>>[0]) => {
      if (opts.held) return answer.promise;
      const { settings } = f.receipt();
      return {
        actorMemberId: opts.wrongAck ? otherWorkspaceId : memberId,
        settings: { ...settings, name: command.request.name, version: nextVersion },
      };
    }
  );
  const editor = { isCurrent: () => current, writer };
  const f = fixture({ ...opts, stagedEdit: editor });
  return {
    ...f,
    writer,
    editor,
    answer,
    retire: () => {
      current = false;
    },
  };
}

async function draft() {
  const field = await screen.findByDisplayValue(privateName);
  await fireEvent.changeText(field, newName);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled());
}

describe('actual staged Business settings editor over synthetic port', () => {
  it('uses a fresh canonical member proof and exact version against the injected port only', async () => {
    const f = stagedFixture();
    await mount(f);
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
    expect(f.writer).toHaveBeenCalledTimes(1);
    const command = f.writer.mock.calls[0]![0];
    expect(command.request).toEqual({
      name: newName,
      expectedMemberId: memberId,
      expectedVersion: f.receipt().settings.version,
    });
    expect(command.workspaceId).toBe(workspaceId);
    expect(screen.getByDisplayValue(newName)).toBeOnTheScreen();
    const methods = f.fetchMock.mock.calls.map(([, init]) => init?.method);
    expect(methods).toEqual(['GET', 'GET', 'GET']);
  });

  it('uses actual guarded staged web route without legacy fallback when writer is removed', async () => {
    const browser = installFakeBrowser();
    const navDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: true } });
    Object.assign(document, { visibilityState: 'visible', hasFocus: () => true });
    const addDescriptor = Object.getOwnPropertyDescriptor(window, 'addEventListener');
    const removeDescriptor = Object.getOwnPropertyDescriptor(window, 'removeEventListener');
    Object.defineProperty(window, 'addEventListener', { configurable: true, value: jest.fn() });
    Object.defineProperty(window, 'removeEventListener', { configurable: true, value: jest.fn() });
    const f = stagedFixture();
    const mounted = await mount(f);
    try {
      await draft();
      const stale = screen.getByRole('button', { name: 'Save changes' }).props.onPress;
      await act(async () => f.updateEditor(undefined));
      expect(screen.getByDisplayValue(newName).props.editable).toBe(false);
      await act(async () => stale?.());
      expect(f.writer).not.toHaveBeenCalled();
      // Reusing the same editor object is still a new committed stage registration.
      await act(async () => f.updateEditor(f.editor));
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Save changes' })).toBeEnabled()
      );
      await act(async () => stale?.());
      expect(f.writer).not.toHaveBeenCalled();
      await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
      expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
      expect(f.writer).toHaveBeenCalledTimes(1);
      expect(f.fetchMock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
    } finally {
      await mounted.unmount();
      browser.restore();
      if (addDescriptor) Object.defineProperty(window, 'addEventListener', addDescriptor);
      else Reflect.deleteProperty(window, 'addEventListener');
      if (removeDescriptor) Object.defineProperty(window, 'removeEventListener', removeDescriptor);
      else Reflect.deleteProperty(window, 'removeEventListener');
      if (navDescriptor) Object.defineProperty(globalThis, 'navigator', navDescriptor);
      else Reflect.deleteProperty(globalThis, 'navigator');
    }
  });

  it('missing explicit writer is read-only and never falls back', async () => {
    const f = fixture({ stagedEdit: { isCurrent: () => true } });
    await mount(f);
    const field = await screen.findByDisplayValue(privateName);
    expect(field.props.editable).toBe(false);
    await fireEvent.changeText(field, newName);
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('tax ID cannot be drafted and native unknown connectivity admits no private read', async () => {
    const f = stagedFixture();
    await mount(f);
    await screen.findByDisplayValue(privateName);
    const tax = screen.getByLabelText('Tax ID');
    expect(tax.props.editable).toBe(false);
    await fireEvent.changeText(tax, 'UNAPPROVED');
    expect(f.writer).not.toHaveBeenCalled();
    expect(f.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('unknown connectivity does not stage', async () => {
    const f = stagedFixture({ withPort: false });
    await mount(f);
    expect(screen.queryByDisplayValue(privateName)).toBeNull();
    expect(f.fetchMock).not.toHaveBeenCalled();
    expect(f.writer).not.toHaveBeenCalled();
  });

  it('wrong member closes the same authorization visit', async () => {
    const f = stagedFixture({ wrongMember: true });
    await mount(f);
    await fireEvent.changeText(await screen.findByDisplayValue(privateName), newName);
    expect(await screen.findByText(/do not have access/i)).toBeOnTheScreen();
    expect(f.writer).not.toHaveBeenCalled();
  });

  it('retiring staged admission while the fresh proof is held never dispatches', async () => {
    const f = stagedFixture({ holdFreshProof: true });
    await mount(f);
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(3));
    f.retire();
    await act(async () => f.fresh.resolve(f.capability()));
    expect(f.writer).not.toHaveBeenCalled();
  });

  it('held fresh proof cannot dispatch across focus ABA', async () => {
    const f = stagedFixture({ holdFreshProof: true });
    await mount(f);
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(f.fetchMock).toHaveBeenCalledTimes(3));
    await act(async () => {
      focus(false);
      focus(true);
      f.fresh.resolve(f.capability());
    });
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    expect(f.writer).not.toHaveBeenCalled();
  });

  it('a definite CAS conflict requires fresh profile review before another staged save', async () => {
    const f = stagedFixture();
    f.writer.mockRejectedValueOnce(
      new ApiError(409, 'settings_version_conflict', 'fixture conflict')
    );
    await mount(f);
    await draft();
    const stale = screen.getByRole('button', { name: 'Save changes' }).props.onPress;
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('These settings changed somewhere else.')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await act(async () => stale?.());
    expect(f.writer).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Load latest settings' }));
    expect(await screen.findByDisplayValue(privateName)).toBeOnTheScreen();
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Business settings saved.')).toBeOnTheScreen();
    expect(f.writer).toHaveBeenCalledTimes(2);
  });

  it('wrong ACK blocks further writes without authoritative recovery or fallback', async () => {
    const f = stagedFixture({ wrongAck: true });
    await mount(f);
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/uncertain outcome/)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Load latest settings' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    expect(f.writer).toHaveBeenCalledTimes(1);
    expect(f.fetchMock.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('held writer receives an exact guard that retires on same-act selection ABA', async () => {
    const f = stagedFixture({ held: true });
    await mount(f);
    await draft();
    await fireEvent.press(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(f.writer).toHaveBeenCalledTimes(1));
    const command = f.writer.mock.calls[0]![0];
    expect(command.isCurrent()).toBe(true);
    await act(async () => {
      f.selectWorkspace(otherWorkspaceId);
      f.selectWorkspace(workspaceId);
      expect(command.isCurrent()).toBe(false);
      f.answer.resolve({
        actorMemberId: memberId,
        settings: { ...f.receipt().settings, name: newName, version: nextVersion },
      });
    });
    expect(screen.queryByText('Business settings saved.')).toBeNull();
    expect(f.writer).toHaveBeenCalledTimes(1);
  });
});
