import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import type { WorkspaceListItem } from '@repo/contracts';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react-native';
import { useContext, type ReactNode } from 'react';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';

import CreateWorkspaceRoute from '@/app/workspace/create';
import { authClient } from '@/lib/authClient';
import { buildSelectedWorkspaceStorageKey } from '@/shell/utils';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { SetupSessionContext } from '@/workspaces/hooks/useWorkspaceSetup';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
  SELLER_USER_ID,
} from '../../utils/shellTestProviders';

const mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), navigate: jest.fn() }),
}));

// The onboarding form is covered by its own tests; here only the props and session binding the route hands it matter.
jest.mock('@/workspaces/onboardingScreen', () => ({ OnboardingScreen: jest.fn(() => null) }));

jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn(), signOut: jest.fn(), getSession: jest.fn() },
}));

const OTHER_USER_ID = 'user-other-2';
const FIRST_SESSION = 'session-1';
const SECOND_SESSION = 'session-2';

type SessionOptions = {
  sessionId?: string | null;
  // The user the session record says it belongs to; defaults to the signed-in user.
  sessionUserId?: string;
  isPending?: boolean;
  isRefetching?: boolean;
  error?: Error | null;
};

// What the setup is told about the session: undefined means the seller is not known, so nothing can be created.
let boundSession: string | null | undefined;

/** Signs the route in as the given seller, with the session record and loading state the test describes. */
function signInAs(userId: string, options: SessionOptions = {}) {
  const { sessionId = FIRST_SESSION, sessionUserId = userId } = options;
  jest.mocked(authClient.useSession).mockReturnValue({
    data: {
      user: { id: userId },
      session: sessionId === null ? undefined : { id: sessionId, userId: sessionUserId },
    },
    isPending: options.isPending ?? false,
    isRefetching: options.isRefetching ?? false,
    error: options.error ?? null,
    refetch: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReturnType<typeof authClient.useSession>);
}

type HarnessProps = {
  workspaces: readonly WorkspaceListItem[];
  queryClient: ReturnType<typeof createTestQueryClient>;
  storage: ReturnType<typeof createMemoryStorage>['storage'];
  client: ApiClient;
};

// Provides the query client, API client and workspace provider the route reads, with a list the test can change.
function CreateRouteHarness({ workspaces, queryClient, storage, client }: HarnessProps): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={client}>
        <WorkspaceProvider storage={storage} userId={SELLER_USER_ID} workspaces={workspaces}>
          <CreateWorkspaceRoute />
        </WorkspaceProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

/** Renders the route with an API client, and returns helpers to re-render with a new list or client. */
async function renderRoute(workspaces: readonly WorkspaceListItem[] = [ACME_WORKSPACE]) {
  const { storage } = createMemoryStorage();
  const queryClient = createTestQueryClient();
  const firstClient = createApiClient('http://api.test', { fetch: jest.fn() });
  const props: HarnessProps = { workspaces, queryClient, storage, client: firstClient };
  const proof = createRootSessionProofFixture(() => authClient.useSession());
  const rendered = await render(<CreateRouteHarness {...props} />, { wrapper: proof.Wrapper });
  /** Re-renders the route after the session, list or client changed. */
  async function refresh(next: Partial<Pick<HarnessProps, 'workspaces' | 'client'>> = {}) {
    Object.assign(props, next);
    await act(async () => {
      rendered.rerender(<CreateRouteHarness {...props} />);
    });
  }
  return { ...rendered, storage, refresh, firstClient, proof };
}

/** The latest props the route handed the onboarding screen. */
function latestScreenProps() {
  const calls = jest.mocked(OnboardingScreen).mock.calls;
  return calls[calls.length - 1]?.[0];
}

describe('workspace/create route', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The stand-in screen records the session binding it was rendered under.
    jest.mocked(OnboardingScreen).mockImplementation(() => {
      boundSession = useContext(SetupSessionContext);
      return <></>;
    });
    signInAs(SELLER_USER_ID);
  });

  it('selects the new business when it is created, and leaves setup once the list shows it', async () => {
    const { storage, refresh } = await renderRoute();

    await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));

    expect(storage.write).toHaveBeenCalledWith(
      buildSelectedWorkspaceStorageKey(SELLER_USER_ID),
      GLOBEX_WORKSPACE.id
    );
    // The list has not caught up yet, so setup stays open rather than leaving to a shell that cannot show the new business.
    expect(mockReplace).not.toHaveBeenCalled();

    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/inbox');
  });

  describe('a settled, coherent session', () => {
    it('hands the setup the seller and the session id', async () => {
      await renderRoute();

      expect(latestScreenProps()?.userId).toBe(SELLER_USER_ID);
      expect(boundSession).toBe(FIRST_SESSION);
    });

    it.each([
      ['a session that belongs to another user', { sessionUserId: OTHER_USER_ID }],
      ['no session record', { sessionId: null }],
      ['an empty session id', { sessionId: '' }],
      ['a session still pending', { isPending: true }],
      ['a session refetching', { isRefetching: true }],
      ['a session in error', { error: new Error('Session lookup failed') }],
    ] satisfies [string, SessionOptions][])(
      'tells the setup the seller is unknown, and accepts no created business, for %s',
      async (_label, options) => {
        signInAs(SELLER_USER_ID, options);
        const { storage } = await renderRoute();

        await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));

        expect(latestScreenProps()?.userId).toBeUndefined();
        expect(boundSession).toBeUndefined();
        expect(storage.write).not.toHaveBeenCalled();
        expect(mockReplace).not.toHaveBeenCalled();
      }
    );

    it('rejects a missing user id even when the session record carries one', async () => {
      jest.mocked(authClient.useSession).mockReturnValue({
        data: { user: undefined, session: { id: FIRST_SESSION, userId: SELLER_USER_ID } },
        isPending: false,
        isRefetching: false,
        error: null,
      } as unknown as ReturnType<typeof authClient.useSession>);
      const { storage } = await renderRoute();

      await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));

      expect(latestScreenProps()?.userId).toBeUndefined();
      expect(storage.write).not.toHaveBeenCalled();
    });

    it.each([
      ['pending', { isPending: true }],
      ['refetching', { isRefetching: true }],
      ['in error', { error: new Error('Session lookup failed') }],
      ['contradicting itself', { sessionUserId: OTHER_USER_ID }],
    ] satisfies [string, SessionOptions][])(
      'kills a callback made while ready once the session is %s, even after readiness returns, and a fresh callback works',
      async (_label, options) => {
        const { storage, refresh } = await renderRoute();
        const oldCallback = latestScreenProps()?.onWorkspaceCreated;

        signInAs(SELLER_USER_ID, options);
        await refresh();
        expect(latestScreenProps()?.userId).toBeUndefined();
        expect(boundSession).toBeUndefined();
        await act(async () => oldCallback?.(GLOBEX_WORKSPACE.id));
        expect(storage.write).not.toHaveBeenCalled();

        signInAs(SELLER_USER_ID);
        await refresh();
        expect(latestScreenProps()?.userId).toBe(SELLER_USER_ID);
        expect(boundSession).toBe(FIRST_SESSION);
        // The callback from before the interruption stays dead even though the same identity is ready again.
        await act(async () => oldCallback?.(GLOBEX_WORKSPACE.id));
        expect(storage.write).not.toHaveBeenCalled();
        expect(mockReplace).not.toHaveBeenCalled();

        await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));
        expect(storage.write).toHaveBeenCalledWith(
          buildSelectedWorkspaceStorageKey(SELLER_USER_ID),
          GLOBEX_WORKSPACE.id
        );
        await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });
        expect(mockReplace).toHaveBeenCalledWith('/inbox');
      }
    );

    it('keeps the setup mounted across a refetch, so the draft is not lost', async () => {
      const { refresh } = await renderRoute();
      const mountsBefore = jest.mocked(OnboardingScreen).mock.calls.length;

      signInAs(SELLER_USER_ID, { isRefetching: true });
      await refresh();
      signInAs(SELLER_USER_ID);
      await refresh();

      // Same key throughout: the screen re-renders with new props instead of remounting.
      expect(jest.mocked(OnboardingScreen).mock.calls.length).toBeGreaterThan(mountsBefore);
      expect(latestScreenProps()?.userId).toBe(SELLER_USER_ID);
    });
  });

  it('retires an old created callback across a same-tick SDK proof ABA before the route commits', async () => {
    const { storage, refresh, proof } = await renderRoute();
    const retained = latestScreenProps()?.onWorkspaceCreated;
    const renders = jest.mocked(OnboardingScreen).mock.calls.length;

    await act(async () => {
      signInAs(SELLER_USER_ID, { isRefetching: true });
      proof.notify();
      signInAs(SELLER_USER_ID);
      proof.notify();
      expect(jest.mocked(OnboardingScreen).mock.calls).toHaveLength(renders);
      expect(retained?.(GLOBEX_WORKSPACE.id)).toBe(false);
    });

    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));
    expect(storage.write).toHaveBeenCalledWith(
      buildSelectedWorkspaceStorageKey(SELLER_USER_ID),
      GLOBEX_WORKSPACE.id
    );
    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });
    expect(mockReplace).toHaveBeenCalledWith('/inbox');
  });

  it('does not grant create or navigation when the local session is settled but the root is absent', async () => {
    const { storage } = createMemoryStorage();
    const queryClient = createTestQueryClient();
    const client = createApiClient('http://api.test', { fetch: jest.fn() });
    await render(
      <CreateRouteHarness
        client={client}
        queryClient={queryClient}
        storage={storage}
        workspaces={[ACME_WORKSPACE]}
      />
    );

    expect(latestScreenProps()?.userId).toBeUndefined();
    expect(boundSession).toBeUndefined();
    expect(latestScreenProps()?.account).toBeUndefined();
    expect(latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id)).toBe(false);
    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('ignores a create that finishes for the previous seller after the session changed', async () => {
    const { storage, refresh } = await renderRoute();
    const staleCallback = latestScreenProps()?.onWorkspaceCreated;

    signInAs(OTHER_USER_ID);
    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });
    await act(async () => staleCallback?.(GLOBEX_WORKSPACE.id));
    await refresh();

    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(latestScreenProps()?.userId).toBe(OTHER_USER_ID);
  });

  it('opens a fresh setup, and ignores the old callback, when the same seller gets a new session', async () => {
    const { storage, refresh } = await renderRoute();
    const firstKey = jest.mocked(OnboardingScreen).mock.calls.length;
    const staleCallback = latestScreenProps()?.onWorkspaceCreated;

    signInAs(SELLER_USER_ID, { sessionId: SECOND_SESSION });
    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });
    await act(async () => staleCallback?.(GLOBEX_WORKSPACE.id));
    await refresh();

    expect(jest.mocked(OnboardingScreen).mock.calls.length).toBeGreaterThan(firstKey);
    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('opens a fresh setup, and ignores the old callback, when the API client is swapped', async () => {
    const { storage, refresh } = await renderRoute();
    const staleCallback = latestScreenProps()?.onWorkspaceCreated;

    await refresh({
      client: createApiClient('http://api.test', { fetch: jest.fn() }),
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });
    await act(async () => staleCallback?.(GLOBEX_WORKSPACE.id));
    await refresh();

    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('does not carry a created business over to the next seller whose list happens to include it', async () => {
    const { refresh } = await renderRoute();
    await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));
    expect(mockReplace).not.toHaveBeenCalled();

    signInAs(OTHER_USER_ID);
    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });

    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('does not carry a created business over to the same seller’s next session', async () => {
    const { refresh } = await renderRoute();
    await act(async () => latestScreenProps()?.onWorkspaceCreated?.(GLOBEX_WORKSPACE.id));

    signInAs(SELLER_USER_ID, { sessionId: SECOND_SESSION });
    await refresh({ workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE] });

    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('ignores a create that finishes after the route was left', async () => {
    const { storage, unmount } = await renderRoute();
    const staleCallback = latestScreenProps()?.onWorkspaceCreated;

    await unmount();
    await act(async () => staleCallback?.(GLOBEX_WORKSPACE.id));

    expect(storage.write).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

it('refuses a retained onboarding sign-out when the actual actor changes before rerender', async () => {
  jest.clearAllMocks();
  signInAs(SELLER_USER_ID, { sessionId: 'sdk-route-retire' });
  await renderRoute();
  const action = jest.mocked(OnboardingScreen).mock.calls.at(-1)?.[0]?.onSignOut;
  expect(action).toBeDefined();
  signInAs(OTHER_USER_ID, { sessionId: 'sdk-route-replacement' });
  await act(async () => {
    expect(await action?.()).toBe(false);
  });
  expect(authClient.signOut).not.toHaveBeenCalled();
});
