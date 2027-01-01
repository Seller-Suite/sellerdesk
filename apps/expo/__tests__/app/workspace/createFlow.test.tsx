import { ApiClientProvider, createApiClient, listWorkspaces, useApiClient } from '@repo/api-client';
import {
  DEFAULT_PLAN_CODE,
  IDEMPOTENCY_KEY_HEADER,
  PLAN_CATALOGUE,
  type WorkspaceListItem,
  WorkspaceRole,
} from '@repo/contracts';
import { ThemeModeProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import type { ComponentProps } from 'react';
import { createRootSessionProofFixture } from '../../utils/rootSessionProofFixture';

import CreateWorkspaceRoute from '@/app/workspace/create';
import { authClient } from '@/lib/authClient';
import { WorkspaceProvider } from '@/shell/workspaceContext';
import { buildSelectedWorkspaceStorageKey } from '@/shell/utils';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

const mockReplace = jest.fn();
const mockPressHandlers = new Map<string, () => void | Promise<void>>();
// Retain the mounted feature's actual action callback without replacing the real visible button.
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: ComponentProps<typeof actual.Button>) => {
      if (typeof props.label === 'string' && typeof props.onPress === 'function') {
        mockPressHandlers.set(props.label, props.onPress as () => void | Promise<void>);
      }
      return <actual.Button {...props} />;
    },
  };
});
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), navigate: jest.fn() }),
}));

jest.mock('@/lib/authClient', () => ({
  authClient: { useSession: jest.fn(), signOut: jest.fn() },
}));

// The device country is fixed so these tests give the same result on any machine's time zone and language.
jest.mock('@/workspaces/utils', () => ({
  ...jest.requireActual('@/workspaces/utils'),
  getDeviceCountry: () => 'IN',
}));

// Unconfirmed creates live in memory for the app session, so every test signs in as a seller no other test used.
let sellerSequence = 0;
let SELLER_ID = '';
const OTHER_SELLER_ID = 'seller-2';
const CREATE_BUTTON_NAME = `Create workspace on ${PLAN_CATALOGUE[DEFAULT_PLAN_CODE].name}`;
const NARROW_WIDTH = 390;
const WIDE_WIDTH = 1280;
const RETRY_WINDOW_MS = 20000;
const NEW_WORKSPACE: WorkspaceListItem = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Linen Boutique',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['workspace.owner'],
};

type FetchCall = [RequestInfo | URL, RequestInit?];
type SessionState = {
  isPending?: boolean;
  isRefetching?: boolean;
  error?: Error | null;
  // The user the session record claims to belong to, when it contradicts the signed-in user.
  sessionUserId?: string;
};

// A synthetic API: the list is what GET returns, creates answer from a queue, and a created workspace joins the list.
type SyntheticApi = {
  fetch: jest.Mock<Promise<Response>, FetchCall>;
  listed: WorkspaceListItem[];
  failList: boolean;
  createAnswers: (Response | Error | 'hold')[];
  releaseHeld: () => void;
  posts: () => { body: Record<string, unknown>; key: string | null; signal?: AbortSignal | null }[];
};

/** Builds the synthetic API the route talks to through the real Hono client and api-client functions. */
function createSyntheticApi(): SyntheticApi {
  const api: SyntheticApi = {
    listed: [],
    failList: false,
    createAnswers: [],
    releaseHeld: () => undefined,
    posts: () =>
      api.fetch.mock.calls
        .map(([input, init]) => ({ request: new Request(input, init), init }))
        .filter(({ request }) => request.method === 'POST')
        .map(({ init }) => ({
          body: JSON.parse(String(init?.body)) as Record<string, unknown>,
          key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
          signal: init?.signal,
        })),
    fetch: jest.fn<Promise<Response>, FetchCall>(async (input, init) => {
      const request = new Request(input, init);
      if (request.method === 'GET') {
        if (api.failList) throw new TypeError('Network request failed');
        return Response.json({ workspaces: api.listed });
      }
      const answer = api.createAnswers.shift();
      if (answer === 'hold') {
        return new Promise<Response>((resolve, reject) => {
          // A real fetch rejects when its request is aborted.
          init?.signal?.addEventListener('abort', () => {
            const aborted = new Error('The request was aborted.');
            aborted.name = 'AbortError';
            reject(aborted);
          });
          api.releaseHeld = () => {
            api.listed = [NEW_WORKSPACE];
            resolve(Response.json({ workspace: NEW_WORKSPACE }, { status: 201 }));
          };
        });
      }
      if (!answer) throw new Error('No create answer queued');
      if (answer instanceof Error) throw answer;
      if (answer.ok) api.listed = [NEW_WORKSPACE];
      return answer;
    }),
  };
  return api;
}

const createdAnswer = () => Response.json({ workspace: NEW_WORKSPACE }, { status: 201 });
const replayedAnswer = () => Response.json({ workspace: NEW_WORKSPACE }, { status: 200 });

/** Stands in for the workspace stack: one workspaces query per seller feeding the workspace provider, as the shell does. */
function WorkspaceStackStub({ storage }: { storage: { read: jest.Mock; write: jest.Mock } }) {
  const client = useApiClient();
  const { data } = authClient.useSession();
  const userId = data?.user.id;
  const { data: workspaces = [] } = useQuery({
    queryKey: [...WORKSPACES_QUERY_KEY, userId],
    queryFn: ({ signal }) => listWorkspaces(client, { signal }),
    retry: false,
  });
  return (
    <WorkspaceProvider storage={storage} userId={userId} workspaces={workspaces}>
      <CreateWorkspaceRoute />
    </WorkspaceProvider>
  );
}

/** Sets the signed-in seller the route sees. */
function signInAs(userId: string, sessionId = 'session-1', state: SessionState = {}) {
  const { sessionUserId = userId, ...loading } = state;
  jest.mocked(authClient.useSession).mockReturnValue({
    data: { user: { id: userId }, session: { id: sessionId, userId: sessionUserId } },
    isPending: false,
    isRefetching: false,
    error: null,
    ...loading,
  } as unknown as ReturnType<typeof authClient.useSession>);
}

// Sets the window width that useWindowDimensions reports. Jest does not lay out real CSS, so this proves the flow works at both widths, not the rendered layout.
function setWindowWidth(width: number) {
  Dimensions.set({
    window: { width, height: 900, scale: 1, fontScale: 1 },
    screen: { width, height: 900, scale: 1, fontScale: 1 },
  });
}

/** Renders the real route, onboarding screen, hooks and api-client against the synthetic API. */
async function renderCreateFlow(api: SyntheticApi) {
  const client = createApiClient('http://api.test', { fetch: api.fetch });
  const values = new Map<string, string>();
  const storage = {
    read: jest.fn(async (key: string) => values.get(key) ?? null),
    write: jest.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
  };
  const themeStorage = { read: async () => null, write: async () => undefined };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: 0 } },
  });
  const tree = () => (
    <ThemeModeProvider storage={themeStorage}>
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>
          <WorkspaceStackStub storage={storage} />
        </ApiClientProvider>
      </QueryClientProvider>
    </ThemeModeProvider>
  );
  const proof = createRootSessionProofFixture(() => authClient.useSession());
  const rendered = await render(tree(), { wrapper: proof.Wrapper });
  return {
    ...rendered,
    queryClient,
    storage,
    proof,
    rerenderFlow: async () => {
      proof.notify();
      await rendered.rerender(tree());
    },
  };
}

/** Fills the business step with the given name and continues to the plan step. */
async function continueToPlan(name: string) {
  await fireEvent.changeText(screen.getByLabelText(/^Business name/), name);
  await fireEvent.press(screen.getByRole('combobox', { name: 'Category' }));
  await fireEvent.press(screen.getByRole('option', { name: 'Footwear' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('header', { name: 'Choose a plan' });
}

/** Presses create and lets time pass, so any automatic retry or queued send would show up as an extra request. */
async function pressCreate() {
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
  });
}

describe('workspace create flow, route to API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPressHandlers.clear();
    jest.useFakeTimers({ advanceTimers: true });
    sellerSequence += 1;
    SELLER_ID = `seller-${sellerSequence}`;
    signInAs(SELLER_ID);
    setWindowWidth(NARROW_WIDTH);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => setWindowWidth(NARROW_WIDTH));

  it.each([
    ['a 390px window', NARROW_WIDTH],
    ['a 1280px window', WIDE_WIDTH],
  ])(
    'creates one workspace on %s, selects it and leaves setup once the list confirms it',
    async (_label, width) => {
      setWindowWidth(width);
      const api = createSyntheticApi();
      api.createAnswers = [createdAnswer()];
      const flow = await renderCreateFlow(api);

      await continueToPlan('Linen Boutique');
      await pressCreate();

      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(api.posts()).toHaveLength(1);
      expect(api.posts()[0]?.body).toMatchObject({ name: 'Linen Boutique', category: 'Footwear' });
      expect(api.posts()[0]?.key).toBeTruthy();
      expect(flow.storage.write).toHaveBeenCalledWith(
        buildSelectedWorkspaceStorageKey(SELLER_ID),
        NEW_WORKSPACE.id
      );
      expect(flow.queryClient.getQueryData([...WORKSPACES_QUERY_KEY, SELLER_ID])).toEqual([
        NEW_WORKSPACE,
      ]);
      flow.queryClient.clear();
    }
  );

  it('refuses a retained create button after the actual SDK proof goes unsettled and ready in the same tick', async () => {
    const api = createSyntheticApi();
    api.createAnswers = [createdAnswer()];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    const oldPress = mockPressHandlers.get(CREATE_BUTTON_NAME);
    expect(oldPress).toBeDefined();

    await act(async () => {
      signInAs(SELLER_ID, 'session-1', { isRefetching: true });
      flow.proof.notify();
      signInAs(SELLER_ID);
      flow.proof.notify();
      expect(mockPressHandlers.get(CREATE_BUTTON_NAME)).toBe(oldPress);
      oldPress?.();
      await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    });

    expect(api.posts()).toHaveLength(0);
    expect(mockReplace).not.toHaveBeenCalled();
    await pressCreate();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
    expect(api.posts()).toHaveLength(1);
    flow.queryClient.clear();
  });

  it('does not publish a response body from a retired root, and retries only the same explicit intent', async () => {
    const api = createSyntheticApi();
    const response = createdAnswer();
    let resolveBody: ((value: unknown) => void) | undefined;
    const readBody = jest.spyOn(response, 'json').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveBody = resolve;
        })
    );
    api.createAnswers = [response, replayedAnswer()];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');

    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    });
    await waitFor(() => expect(readBody).toHaveBeenCalledTimes(1));
    expect(api.posts()).toHaveLength(1);

    await act(async () => {
      signInAs(SELLER_ID, 'session-1', { isRefetching: true });
      flow.proof.notify();
      signInAs(SELLER_ID);
      flow.proof.notify();
      resolveBody?.({ workspace: NEW_WORKSPACE });
      await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(flow.storage.write).not.toHaveBeenCalledWith(
      expect.stringContaining(SELLER_ID),
      NEW_WORKSPACE.id
    );
    expect(flow.queryClient.getQueryData([...WORKSPACES_QUERY_KEY, SELLER_ID])).toEqual([]);
    expect(api.posts()).toHaveLength(1);

    await pressCreate();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
    const posts = api.posts();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ key: posts[0]?.key, body: posts[0]?.body });
    flow.queryClient.clear();
  });

  it('still leaves setup when the list refresh after a confirmed create fails', async () => {
    const api = createSyntheticApi();
    api.createAnswers = [createdAnswer()];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    await waitFor(() => expect(api.fetch).toHaveBeenCalled());
    api.failList = true;

    await pressCreate();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
    expect(api.posts()).toHaveLength(1);
    flow.queryClient.clear();
  });

  it('repeats an unconfirmed create only on the seller’s explicit press, with the same intent and key', async () => {
    const api = createSyntheticApi();
    api.createAnswers = [new TypeError('Network request failed'), replayedAnswer()];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');

    await pressCreate();

    expect(
      await screen.findByText(/connection|network|internet/i, undefined, { timeout: 2000 })
    ).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
    // Nothing is retried or queued: more time passing sends nothing until the seller presses again.
    await act(async () => {
      await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    });
    expect(api.posts()).toHaveLength(1);

    await pressCreate();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
    const posts = api.posts();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ key: posts[0]?.key, body: posts[0]?.body });
    flow.queryClient.clear();
  });

  it('refuses a different business after an unconfirmed create, so no unreviewed duplicate is sent', async () => {
    const api = createSyntheticApi();
    api.createAnswers = [new TypeError('Network request failed')];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    await pressCreate();
    await screen.findByText(/connection|network|internet/i, undefined, { timeout: 2000 });

    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));
    await fireEvent.changeText(screen.getByLabelText(/^Business name/), 'Linen Traders');
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('header', { name: 'Choose a plan' });
    await pressCreate();

    expect(await screen.findByText(/same details/i)).toBeOnTheScreen();
    expect(api.posts()).toHaveLength(1);
    expect(mockReplace).not.toHaveBeenCalled();
    flow.queryClient.clear();
  });

  it('keeps halting a different business after a later rejection of the same key, until a receipt arrives', async () => {
    const api = createSyntheticApi();
    api.createAnswers = [
      new TypeError('Network request failed'),
      Response.json(
        { error: { code: 'plan_limit_reached', message: 'Your plan allows 1 workspace.' } },
        { status: 403 }
      ),
    ];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    await pressCreate();
    await screen.findByText(/connection|network|internet/i, undefined, { timeout: 2000 });
    await pressCreate();
    await screen.findByText('Your plan allows 1 workspace.');

    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));
    await fireEvent.changeText(screen.getByLabelText(/^Business name/), 'Linen Traders');
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('header', { name: 'Choose a plan' });
    await pressCreate();

    expect(await screen.findByText(/same details/i)).toBeOnTheScreen();
    expect(api.posts()).toHaveLength(2);
    flow.queryClient.clear();
  });

  it('drops the reviewed form on a same-seller session swap, and then only the same details go out, under the same key', async () => {
    const api = createSyntheticApi();
    api.createAnswers = ['hold', replayedAnswer()];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    });
    await waitFor(() => expect(api.posts()).toHaveLength(1));

    signInAs(SELLER_ID, 'session-2');
    await act(async () => flow.rerenderFlow());
    expect(api.posts()[0]?.signal?.aborted).toBe(true);
    await act(async () => {
      api.releaseHeld();
      await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    });

    // The old reviewed form is gone with its screen; nothing was reported or sent under the new session.
    expect(screen.queryByRole('header', { name: 'Choose a plan' })).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(api.posts()).toHaveLength(1);

    await continueToPlan('Linen Traders');
    await pressCreate();
    expect(await screen.findByText(/same details/i)).toBeOnTheScreen();
    expect(api.posts()).toHaveLength(1);

    await fireEvent.press(screen.getByRole('button', { name: 'Back to business setup' }));
    await fireEvent.changeText(screen.getByLabelText(/^Business name/), 'Linen Boutique');
    await fireEvent.press(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('header', { name: 'Choose a plan' });
    await pressCreate();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
    const posts = api.posts();
    expect(posts).toHaveLength(2);
    expect(posts[1]).toMatchObject({ key: posts[0]?.key, body: posts[0]?.body });
    flow.queryClient.clear();
  });

  it('cancels a create in flight and ignores its result when the signed-in seller changes', async () => {
    const api = createSyntheticApi();
    api.createAnswers = ['hold'];
    const flow = await renderCreateFlow(api);
    await continueToPlan('Linen Boutique');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
    });
    await waitFor(() => expect(api.posts()).toHaveLength(1));

    signInAs(OTHER_SELLER_ID);
    await act(async () => flow.rerenderFlow());
    expect(api.posts()[0]?.signal?.aborted).toBe(true);
    await act(async () => {
      api.releaseHeld();
      await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
    });

    expect(mockReplace).not.toHaveBeenCalled();
    expect(flow.storage.write).not.toHaveBeenCalledWith(
      expect.stringContaining(SELLER_ID),
      NEW_WORKSPACE.id
    );
    expect(flow.queryClient.getQueryData([...WORKSPACES_QUERY_KEY, SELLER_ID]) ?? []).toEqual([]);
    expect(api.posts()).toHaveLength(1);
    flow.queryClient.clear();
  });

  it.each([
    ['refetching', { isRefetching: true }],
    ['pending', { isPending: true }],
    ['in error', { error: new Error('Session lookup failed') }],
    ['contradicting itself', { sessionUserId: 'seller-other' }],
  ] satisfies [string, SessionState][])(
    'cancels a create in flight when the session turns %s, refuses presses until it settles, then repeats only the same intent',
    async (_label, state) => {
      const api = createSyntheticApi();
      api.createAnswers = ['hold', replayedAnswer()];
      const flow = await renderCreateFlow(api);
      await continueToPlan('Linen Boutique');
      await act(async () => {
        fireEvent.press(screen.getByRole('button', { name: CREATE_BUTTON_NAME }));
      });
      await waitFor(() => expect(api.posts()).toHaveLength(1));

      signInAs(SELLER_ID, 'session-1', state);
      await act(async () => flow.rerenderFlow());
      expect(api.posts()[0]?.signal?.aborted).toBe(true);
      await act(async () => {
        api.releaseHeld();
        await jest.advanceTimersByTimeAsync(RETRY_WINDOW_MS);
      });
      // Nothing from the cancelled create is reported, and the draft is still on screen.
      expect(mockReplace).not.toHaveBeenCalled();
      expect(flow.storage.write).not.toHaveBeenCalledWith(
        expect.stringContaining(SELLER_ID),
        NEW_WORKSPACE.id
      );

      await pressCreate();
      expect(await screen.findByText(/still loading/i)).toBeOnTheScreen();
      expect(api.posts()).toHaveLength(1);

      signInAs(SELLER_ID);
      await act(async () => flow.rerenderFlow());
      await pressCreate();

      // The first request may have committed, so the repeat carries the same key and the same details.
      await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/inbox'));
      const posts = api.posts();
      expect(posts).toHaveLength(2);
      expect(posts[1]).toMatchObject({ key: posts[0]?.key, body: posts[0]?.body });
      flow.queryClient.clear();
    }
  );

  it.each([
    ['contradicting itself', { sessionUserId: 'seller-other' }],
    ['pending', { isPending: true }],
    ['refetching', { isRefetching: true }],
    ['in error', { error: new Error('Session lookup failed') }],
  ] satisfies [string, SessionState][])(
    'sends nothing when create is pressed on a screen opened under a session that is %s',
    async (_label, state) => {
      signInAs(SELLER_ID, 'session-1', state);
      const api = createSyntheticApi();
      api.createAnswers = [createdAnswer()];
      const flow = await renderCreateFlow(api);
      await continueToPlan('Linen Boutique');

      await pressCreate();

      expect(await screen.findByText(/still loading/i)).toBeOnTheScreen();
      expect(api.posts()).toHaveLength(0);
      expect(mockReplace).not.toHaveBeenCalled();
      expect(flow.storage.write).not.toHaveBeenCalledWith(
        expect.stringContaining(SELLER_ID),
        NEW_WORKSPACE.id
      );
      flow.queryClient.clear();
    }
  );
});
