import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import { DEFAULT_BUSINESS_CATEGORY, IDEMPOTENCY_KEY_HEADER, WorkspaceRole } from '@repo/contracts';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { CREATE_WORKSPACE_NETWORK_MESSAGE, WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { SetupSessionContext, useWorkspaceSetup } from '@/workspaces/hooks/useWorkspaceSetup';
import * as workspaceUtils from '@/workspaces/utils';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT = { name: 'Acme', category: DEFAULT_BUSINESS_CATEGORY, country: 'IN', currency: 'INR' };
const OTHER_INPUT = { ...INPUT, name: 'Acme Traders' };

type FetchCall = [RequestInfo | URL, RequestInit?];
type Answer = Response | Error | 'hold';
type Identity = {
  userId: string | undefined;
  session: string | null | undefined;
  client: ApiClient;
};
type CreateOutcome = Awaited<ReturnType<ReturnType<typeof useWorkspaceSetup>['createWorkspace']>>;

// Unconfirmed creates stay in memory for the whole app session, so each test signs in as a seller no other test used.
let sellerSequence = 0;
const freshSeller = () => {
  sellerSequence += 1;
  return `setup-seller-${sellerSequence}`;
};

const queryClients: QueryClient[] = [];

/** A fetch answering from a queue, or holding a request until the test responds to it, recording what was sent. */
function createSyntheticFetch(...answers: Answer[]) {
  const queue = [...answers];
  const held: { respond: (response: Response) => void; signal?: AbortSignal | null }[] = [];
  const fetchMock = jest.fn<Promise<Response>, FetchCall>((_input, init) => {
    const next = queue.shift();
    if (next === undefined) return Promise.reject(new Error('No response queued'));
    if (next === 'hold') {
      return new Promise<Response>((resolve) =>
        held.push({ respond: resolve, signal: init?.signal })
      );
    }
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  const requests = () =>
    fetchMock.mock.calls.map(([, init]) => ({
      body: JSON.parse(String(init?.body)),
      key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
    }));
  return {
    queue,
    held,
    fetchMock,
    requests,
    client: createApiClient('http://api.test', { fetch: fetchMock }),
  };
}

/** Renders the hook for a changeable seller, session binding and client. */
async function renderSetup(initial: Identity, onCreated = jest.fn()) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } },
  });
  queryClients.push(queryClient);
  const holder = { client: initial.client, session: initial.session };
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={holder.client}>
        <SetupSessionContext.Provider value={holder.session}>
          {children}
        </SetupSessionContext.Provider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(
    ({ userId }: { userId: string | undefined }) => useWorkspaceSetup(userId, onCreated),
    { wrapper, initialProps: { userId: initial.userId } }
  );
  /** Moves the hook to another seller, session or client. */
  async function moveTo(next: Identity) {
    holder.client = next.client;
    holder.session = next.session;
    await rendered.rerender({ userId: next.userId });
  }
  return { ...rendered, moveTo, onCreated, queryClient };
}

/** Presses create the way the screen does and resolves with what the screen would get. */
async function pressCreate(
  createWorkspace: (input: typeof INPUT) => Promise<CreateOutcome>,
  input: typeof INPUT = INPUT
) {
  let outcome: CreateOutcome | undefined;
  await act(async () => {
    outcome = await createWorkspace(input);
  });
  return outcome as CreateOutcome;
}

const created = () => Response.json({ workspace: WORKSPACE }, { status: 201 });
const replayed = () => Response.json({ workspace: WORKSPACE }, { status: 200 });
const rejected = (status: number, code: string, fields?: Record<string, string>) =>
  Response.json({ error: { code, message: 'Rejected by the server.', fields } }, { status });

describe('useWorkspaceSetup', () => {
  beforeEach(() => {
    jest.useFakeTimers({ advanceTimers: true });
    onlineManager.setOnline(true);
  });

  afterEach(() => {
    for (const queryClient of queryClients.splice(0)) queryClient.clear();
    onlineManager.setOnline(true);
    jest.useRealTimers();
  });

  it('reports the id of the created workspace once, and nothing when the create fails', async () => {
    const synthetic = createSyntheticFetch(created(), rejected(422, 'validation_failed'));
    const { result, onCreated } = await renderSetup({
      userId: freshSeller(),
      session: null,
      client: synthetic.client,
    });

    expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(WORKSPACE.id);

    await pressCreate(result.current.createWorkspace);
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it('does not forget a successful create whose route no longer accepts its receipt', async () => {
    const synthetic = createSyntheticFetch(created(), replayed());
    const onCreated = jest.fn().mockReturnValueOnce(false).mockReturnValue(true);
    const { result } = await renderSetup(
      { userId: freshSeller(), session: null, client: synthetic.client },
      onCreated
    );

    expect(await pressCreate(result.current.createWorkspace)).toMatchObject({ ok: false });
    expect(await pressCreate(result.current.createWorkspace, OTHER_INPUT)).toMatchObject({
      ok: false,
    });
    expect(synthetic.requests()).toHaveLength(1);
    expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });
    expect(synthetic.requests()[1]).toEqual(synthetic.requests()[0]);
    expect(onCreated).toHaveBeenCalledTimes(2);
  });

  it('creates the workspace with the device timezone and publishes it for the seller', async () => {
    const synthetic = createSyntheticFetch(created());
    const userId = freshSeller();
    const { result, queryClient } = await renderSetup({
      userId,
      session: null,
      client: synthetic.client,
    });

    expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });

    const [request] = synthetic.requests();
    expect(request?.body).toMatchObject(INPUT);
    expect(typeof request?.body.timezone === 'string' || request?.body.timezone === undefined).toBe(
      true
    );
    expect(queryClient.getQueryData([...WORKSPACES_QUERY_KEY, userId])).toEqual([WORKSPACE]);
  });

  it('keeps the payload and idempotency key when the timezone changes before an explicit retry', async () => {
    const timezone = jest
      .spyOn(workspaceUtils, 'getDeviceTimezone')
      .mockReturnValue('Asia/Kolkata');
    const synthetic = createSyntheticFetch(new TypeError('Network request failed'), replayed());
    const { result } = await renderSetup({
      userId: freshSeller(),
      session: null,
      client: synthetic.client,
    });

    try {
      await pressCreate(result.current.createWorkspace);
      timezone.mockReturnValue('America/New_York');
      expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });

      const [first, second] = synthetic.requests();
      expect(first?.body.timezone).toBe('Asia/Kolkata');
      expect(first?.key).toBeTruthy();
      expect(second).toEqual(first);
    } finally {
      timezone.mockRestore();
    }
  });

  it('resolves with the field messages when the server rejects the form', async () => {
    const synthetic = createSyntheticFetch(
      rejected(422, 'validation_failed', { name: 'Enter a business name.' })
    );
    const { result } = await renderSetup({
      userId: freshSeller(),
      session: null,
      client: synthetic.client,
    });

    expect(await pressCreate(result.current.createWorkspace)).toEqual({
      ok: false,
      error: { message: 'Rejected by the server.', fields: { name: 'Enter a business name.' } },
    });
  });

  it('resolves with a network error instead of throwing, after exactly one request', async () => {
    const synthetic = createSyntheticFetch(new TypeError('Network request failed'));
    const { result } = await renderSetup({
      userId: freshSeller(),
      session: null,
      client: synthetic.client,
    });

    expect(await pressCreate(result.current.createWorkspace)).toEqual({
      ok: false,
      error: { message: CREATE_WORKSPACE_NETWORK_MESSAGE, isNetworkError: true },
    });
    expect(synthetic.requests()).toHaveLength(1);
  });

  describe('refusals the screen can show', () => {
    it('says the account is still loading, and sends nothing, while the seller or bound session is unknown', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      const { result, moveTo, onCreated } = await renderSetup({
        userId: undefined,
        session: 'session-1',
        client: synthetic.client,
      });

      expect(await pressCreate(result.current.createWorkspace)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('still loading') },
      });
      await moveTo({ userId, session: undefined, client: synthetic.client });
      expect(await pressCreate(result.current.createWorkspace)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('still loading') },
      });

      expect(synthetic.requests()).toHaveLength(0);
      expect(onCreated).not.toHaveBeenCalled();
    });

    it('shows the network message and sends nothing while offline', async () => {
      const synthetic = createSyntheticFetch(created());
      const { result } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });
      onlineManager.setOnline(false);

      expect(await pressCreate(result.current.createWorkspace)).toEqual({
        ok: false,
        error: { message: CREATE_WORKSPACE_NETWORK_MESSAGE, isNetworkError: true },
      });
      expect(synthetic.requests()).toHaveLength(0);
    });

    it('refuses a second press while one is in flight, and reports the workspace once', async () => {
      const synthetic = createSyntheticFetch('hold');
      const { result, onCreated } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });

      let second: CreateOutcome | undefined;
      await act(async () => {
        const first = result.current.createWorkspace(INPUT);
        second = await result.current.createWorkspace(INPUT);
        synthetic.held[0]?.respond(created());
        await first;
      });

      expect(second).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('already being created') },
      });
      expect(synthetic.requests()).toHaveLength(1);
      expect(onCreated).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a network failure', () => new TypeError('Network request failed')],
      ['a 503 reply', () => rejected(503, 'service_unavailable')],
      ['a timeout reply', () => rejected(408, 'request_timeout')],
      ['an unreadable success reply', () => Response.json({ unexpected: true }, { status: 201 })],
    ])(
      'refuses a changed form after %s, without sending a second create',
      async (_label, makeAnswer) => {
        const synthetic = createSyntheticFetch(makeAnswer());
        const { result, onCreated } = await renderSetup({
          userId: freshSeller(),
          session: null,
          client: synthetic.client,
        });

        await pressCreate(result.current.createWorkspace);
        const changed = await pressCreate(result.current.createWorkspace, OTHER_INPUT);

        expect(changed).toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('same details') },
        });
        expect(synthetic.requests()).toHaveLength(1);
        expect(onCreated).not.toHaveBeenCalled();
      }
    );

    it('lets the seller repeat the same details with the same key, and reports one workspace', async () => {
      const synthetic = createSyntheticFetch(new TypeError('Network request failed'), replayed());
      const { result, onCreated } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });

      await pressCreate(result.current.createWorkspace);
      expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });

      const [first, second] = synthetic.requests();
      expect(second).toEqual(first);
      expect(onCreated).toHaveBeenCalledTimes(1);
    });

    it.each([
      [401, 'unauthorized'],
      [403, 'plan_limit_reached'],
      [409, 'idempotency_conflict'],
      [429, 'rate_limited'],
    ])(
      'stays halted after an unconfirmed create is retried and answered %i %s',
      async (status, code) => {
        const synthetic = createSyntheticFetch(
          new TypeError('Network request failed'),
          rejected(status, code),
          created()
        );
        const { result, onCreated } = await renderSetup({
          userId: freshSeller(),
          session: null,
          client: synthetic.client,
        });

        await pressCreate(result.current.createWorkspace);
        await pressCreate(result.current.createWorkspace);
        const changed = await pressCreate(result.current.createWorkspace, OTHER_INPUT);

        expect(changed).toMatchObject({
          ok: false,
          error: { message: expect.stringContaining('same details') },
        });
        expect(synthetic.requests()).toHaveLength(2);
        expect(onCreated).not.toHaveBeenCalled();
      }
    );

    it('lets the form change after a first request is rejected by a proven pre-write reply', async () => {
      const synthetic = createSyntheticFetch(rejected(422, 'validation_failed'), created());
      const { result } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });

      await pressCreate(result.current.createWorkspace);
      expect(await pressCreate(result.current.createWorkspace, OTHER_INPUT)).toEqual({ ok: true });

      const [first, second] = synthetic.requests();
      expect(second?.key).not.toBe(first?.key);
    });
  });

  describe('a create that is no longer the current one', () => {
    it('does not report a workspace after the session changed for the same seller', async () => {
      const synthetic = createSyntheticFetch('hold');
      const userId = freshSeller();
      const { result, moveTo, onCreated, queryClient } = await renderSetup({
        userId,
        session: 'session-1',
        client: synthetic.client,
      });
      let outcome: Promise<CreateOutcome> = Promise.resolve({ ok: true });
      await act(async () => {
        outcome = result.current.createWorkspace(INPUT);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));

      await moveTo({ userId, session: 'session-2', client: synthetic.client });
      expect(synthetic.held[0]?.signal?.aborted).toBe(true);
      let settled: CreateOutcome | undefined;
      await act(async () => {
        synthetic.held[0]?.respond(created());
        settled = await outcome;
      });

      expect(settled).toMatchObject({ ok: false });
      expect(onCreated).not.toHaveBeenCalled();
      expect(queryClient.getQueryData([...WORKSPACES_QUERY_KEY, userId])).toBeUndefined();
    });

    it('keeps a receipt nobody saw halted: changed details are refused, the same details replay and are reported once', async () => {
      const synthetic = createSyntheticFetch('hold', replayed());
      const userId = freshSeller();
      const { result, moveTo, onCreated } = await renderSetup({
        userId,
        session: 'session-1',
        client: synthetic.client,
      });
      let outcome: Promise<CreateOutcome> = Promise.resolve({ ok: true });
      await act(async () => {
        outcome = result.current.createWorkspace(INPUT);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));
      await moveTo({ userId, session: 'session-2', client: synthetic.client });
      await act(async () => {
        synthetic.held[0]?.respond(created());
        await outcome;
      });
      expect(onCreated).not.toHaveBeenCalled();

      expect(await pressCreate(result.current.createWorkspace, OTHER_INPUT)).toMatchObject({
        ok: false,
        error: { message: expect.stringContaining('same details') },
      });
      expect(await pressCreate(result.current.createWorkspace)).toEqual({ ok: true });

      const [first, second] = synthetic.requests();
      expect(synthetic.requests()).toHaveLength(2);
      expect(second).toEqual(first);
      expect(onCreated).toHaveBeenCalledTimes(1);
      expect(onCreated).toHaveBeenCalledWith(WORKSPACE.id);
    });

    it('sends nothing from a retained create after the session or client changed', async () => {
      const oldFetch = createSyntheticFetch(created());
      const newFetch = createSyntheticFetch(created());
      const userId = freshSeller();
      const { result, moveTo, onCreated } = await renderSetup({
        userId,
        session: 'session-1',
        client: oldFetch.client,
      });
      const retainedCreate = result.current.createWorkspace;

      await moveTo({ userId, session: 'session-2', client: newFetch.client });

      expect(await pressCreate(retainedCreate)).toMatchObject({ ok: false });
      expect(oldFetch.requests()).toHaveLength(0);
      expect(newFetch.requests()).toHaveLength(0);
      expect(onCreated).not.toHaveBeenCalled();
    });

    it('does not report a workspace to a seller who has changed', async () => {
      const synthetic = createSyntheticFetch('hold');
      const { result, moveTo, onCreated, queryClient } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });
      let outcome: Promise<CreateOutcome> = Promise.resolve({ ok: true });
      await act(async () => {
        outcome = result.current.createWorkspace(INPUT);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));

      const nextSeller = freshSeller();
      await moveTo({ userId: nextSeller, session: null, client: synthetic.client });
      await act(async () => {
        synthetic.held[0]?.respond(created());
        await outcome;
      });

      expect(onCreated).not.toHaveBeenCalled();
      expect(queryClient.getQueryData([...WORKSPACES_QUERY_KEY, nextSeller])).toBeUndefined();
    });

    it('does not report a workspace after the screen unmounted, and a retained create sends nothing', async () => {
      const synthetic = createSyntheticFetch('hold', created());
      const { result, unmount, onCreated } = await renderSetup({
        userId: freshSeller(),
        session: null,
        client: synthetic.client,
      });
      const retainedCreate = result.current.createWorkspace;
      let outcome: Promise<CreateOutcome> = Promise.resolve({ ok: true });
      await act(async () => {
        outcome = retainedCreate(INPUT);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));
      await unmount();
      expect(synthetic.held[0]?.signal?.aborted).toBe(true);

      await act(async () => {
        synthetic.held[0]?.respond(created());
        await outcome;
      });
      expect(await pressCreate(retainedCreate)).toMatchObject({ ok: false });

      expect(onCreated).not.toHaveBeenCalled();
      expect(synthetic.requests()).toHaveLength(1);
    });
  });
});
