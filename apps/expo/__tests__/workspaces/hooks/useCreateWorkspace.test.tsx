import { ApiClientProvider, createApiClient, type ApiClient } from '@repo/api-client';
import {
  DEFAULT_BUSINESS_CATEGORY,
  IDEMPOTENCY_KEY_HEADER,
  WorkspaceRole,
  type CreateWorkspaceRequest,
} from '@repo/contracts';
import {
  MutationCache,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { CreateRefusedError, useCreateWorkspace } from '@/workspaces/hooks/useCreateWorkspace';

const WORKSPACE = {
  id: '3f6c1b9e-4a52-4e0b-9d7a-1c2b3d4e5f60',
  name: 'Acme',
  timezone: 'Asia/Kolkata',
  role: WorkspaceRole.OWNER,
  permissions: ['inbox.read'],
};
const INPUT: CreateWorkspaceRequest = {
  name: 'Acme',
  category: DEFAULT_BUSINESS_CATEGORY,
  country: 'IN',
  currency: 'INR',
};
const OTHER_INPUT: CreateWorkspaceRequest = { ...INPUT, name: 'Acme Traders' };

type FetchCall = [RequestInfo | URL, RequestInit?];
type Answer = Response | Error | 'hold';
type Held = { respond: (response: Response) => void; signal?: AbortSignal | null };
type Identity = {
  userId: string | undefined;
  sessionId: string | null | undefined;
  client: ApiClient;
};

// Intents live in memory for the whole app session, so every test signs in as a seller no other test has used.
let sellerSequence = 0;
const freshSeller = () => {
  sellerSequence += 1;
  return `seller-${sellerSequence}`;
};

const queryClients: QueryClient[] = [];

/** A fetch that answers from a queue, or holds a request until the test responds to it, and records every request. */
function createSyntheticFetch(...answers: Answer[]) {
  const queue = [...answers];
  const held: Held[] = [];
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
      key: new Headers(init?.headers).get(IDEMPOTENCY_KEY_HEADER),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    }));
  return {
    queue,
    held,
    fetchMock,
    requests,
    client: createApiClient('http://api.test', { fetch: fetchMock }),
  };
}

type SyntheticFetch = ReturnType<typeof createSyntheticFetch>;

/** Renders the hook for a changeable seller, session and client against the query client. */
async function renderCreate(initial: Identity, beforeDispatch?: () => Promise<void>) {
  // A mutation cache hook runs after the press was claimed and before the request is dispatched, so a test can change things in between.
  const queryClient = new QueryClient({
    mutationCache: new MutationCache({ onMutate: beforeDispatch }),
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: 0 } },
  });
  queryClients.push(queryClient);
  const setQueryData = jest.spyOn(queryClient, 'setQueryData');
  const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
  const holder = { client: initial.client };
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={holder.client}>{children}</ApiClientProvider>
    </QueryClientProvider>
  );
  const rendered = await renderHook(
    ({ userId, sessionId }: Omit<Identity, 'client'>) => useCreateWorkspace(userId, sessionId),
    { wrapper, initialProps: { userId: initial.userId, sessionId: initial.sessionId } }
  );
  /** Moves the hook to another seller, session or client. */
  async function moveTo(next: Identity) {
    holder.client = next.client;
    await rendered.rerender({ userId: next.userId, sessionId: next.sessionId });
  }
  return { ...rendered, moveTo, queryClient, setQueryData, invalidate };
}

type Rendered = Awaited<ReturnType<typeof renderCreate>>;
type Outcome = { ok: true; replayed: boolean } | { ok: false; error: unknown };
type Press = (input: CreateWorkspaceRequest) => Promise<{ replayed: boolean }>;

/** Starts a press and settles it into an Outcome without throwing. */
function startPress(create: Press, input: CreateWorkspaceRequest = INPUT): Promise<Outcome> {
  return create(input).then(
    ({ replayed }): Outcome => ({ ok: true, replayed }),
    (error: unknown): Outcome => ({ ok: false, error })
  );
}

/** Presses create the way the screen does, and resolves with what the press produced. */
async function press(create: Press, input: CreateWorkspaceRequest = INPUT): Promise<Outcome> {
  let outcome: Outcome | undefined;
  await act(async () => {
    outcome = await startPress(create, input);
  });
  return outcome as Outcome;
}

/** Builds a failed reply in the shared error envelope. */
function failure(status: number, code: string) {
  return Response.json({ error: { code, message: 'Rejected by the server.' } }, { status });
}

const created = () => Response.json({ workspace: WORKSPACE }, { status: 201 });
const replayed = () => Response.json({ workspace: WORKSPACE }, { status: 200 });

/** Asserts a press was refused with the given reason. */
function expectRefused(outcome: Outcome, reason: CreateRefusedError['reason']) {
  expect(outcome.ok).toBe(false);
  const { error } = outcome as { error: unknown };
  expect(error).toBeInstanceOf(CreateRefusedError);
  expect((error as CreateRefusedError).reason).toBe(reason);
}

/** Leaves a seller with an unconfirmed create: the first request failed in a way that proves nothing. */
async function leaveUnconfirmed(rendered: Rendered, synthetic: SyntheticFetch) {
  synthetic.queue.unshift(new TypeError('Network request failed'));
  const outcome = await press(rendered.result.current.mutateAsync);
  expect(outcome.ok).toBe(false);
  expect(synthetic.requests()).toHaveLength(1);
}

describe('useCreateWorkspace', () => {
  beforeEach(() => {
    jest.useFakeTimers({ advanceTimers: true });
    onlineManager.setOnline(true);
  });

  afterEach(() => {
    for (const queryClient of queryClients.splice(0)) queryClient.clear();
    onlineManager.setOnline(true);
    jest.useRealTimers();
  });

  describe('one request per press', () => {
    it('sends one request with a valid key, publishes the acknowledged workspace and refreshes the list', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      const { result, queryClient, invalidate } = await renderCreate({
        userId,
        sessionId: null,
        client: synthetic.client,
      });
      const queryKey = [...WORKSPACES_QUERY_KEY, userId];

      const outcome = await press(result.current.mutateAsync);

      expect(outcome).toEqual({ ok: true, replayed: false });
      expect(synthetic.requests()).toHaveLength(1);
      expect(synthetic.requests()[0]?.key).toMatch(/^[\x21-\x7E]{1,128}$/);
      expect(queryClient.getQueryData(queryKey)).toEqual([WORKSPACE]);
      expect(invalidate).toHaveBeenCalledWith({ queryKey, exact: true });
    });

    it.each([
      ['a network failure', () => new TypeError('Network request failed')],
      ['a 503 reply', () => failure(503, 'service_unavailable')],
    ])('never retries %s on its own', async (_label, makeAnswer) => {
      const synthetic = createSyntheticFetch(makeAnswer(), created());
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      const outcome = await press(result.current.mutateAsync);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });

      expect(outcome.ok).toBe(false);
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('exposes the API error of a failed create', async () => {
      const synthetic = createSyntheticFetch(failure(403, 'plan_limit_reached'));
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      await press(result.current.mutateAsync);

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error).toMatchObject({ status: 403, code: 'plan_limit_reached' });
    });

    it('lets only one press through when two arrive in the same tick', async () => {
      const synthetic = createSyntheticFetch('hold');
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      let second: Outcome | undefined;
      await act(async () => {
        const first = startPress(result.current.mutateAsync);
        second = await startPress(result.current.mutateAsync);
        synthetic.held[0]?.respond(created());
        await first;
      });

      expectRefused(second as Outcome, 'busy');
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('refuses a different form while a create is in flight', async () => {
      const synthetic = createSyntheticFetch('hold');
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      let pending: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pending = startPress(result.current.mutateAsync);
      });

      expectRefused(await press(result.current.mutateAsync, OTHER_INPUT), 'busy');

      await act(async () => {
        synthetic.held[0]?.respond(created());
        await pending;
      });
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('sends a second create only after the first has finished, and then with a new key', async () => {
      const synthetic = createSyntheticFetch(created(), created());
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      await press(result.current.mutateAsync);
      await press(result.current.mutateAsync);

      const [first, second] = synthetic.requests();
      expect(first?.key).not.toBe(second?.key);
    });
  });

  describe('readiness and connectivity', () => {
    it('sends nothing while the seller is not known', async () => {
      const synthetic = createSyntheticFetch(created());
      const { result } = await renderCreate({
        userId: undefined,
        sessionId: null,
        client: synthetic.client,
      });

      expectRefused(await press(result.current.mutateAsync), 'not-ready');

      expect(synthetic.requests()).toHaveLength(0);
    });

    it('sends nothing while a bound session is not known, and sends once it is', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      const { result, moveTo } = await renderCreate({
        userId,
        sessionId: undefined,
        client: synthetic.client,
      });

      expectRefused(await press(result.current.mutateAsync), 'not-ready');
      expect(synthetic.requests()).toHaveLength(0);

      await moveTo({ userId, sessionId: 'session-1', client: synthetic.client });
      expect(await press(result.current.mutateAsync)).toMatchObject({ ok: true });
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('refuses while offline, queues nothing, and sends nothing when the device comes back', async () => {
      const synthetic = createSyntheticFetch(created());
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      onlineManager.setOnline(false);

      expectRefused(await press(result.current.mutateAsync), 'offline');
      onlineManager.setOnline(true);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });

      expect(synthetic.requests()).toHaveLength(0);
    });

    it('does not pause a create that is already on its way when the device goes offline', async () => {
      const synthetic = createSyntheticFetch('hold');
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      let pending: Promise<unknown> = Promise.resolve();
      await act(async () => {
        pending = startPress(result.current.mutateAsync);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));

      onlineManager.setOnline(false);
      await act(async () => {
        synthetic.held[0]?.respond(created());
        await pending;
      });

      expect(result.current.isPaused).toBe(false);
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('proves the device is still online at dispatch: a press that loses connectivity right after its check sends nothing and is never queued', async () => {
      const synthetic = createSyntheticFetch(created(), created());
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      let outcome: Promise<Outcome> = Promise.resolve({ ok: true, replayed: false });
      await act(async () => {
        outcome = startPress(result.current.mutateAsync);
        onlineManager.setOnline(false);
        await outcome;
      });
      expectRefused(await outcome, 'offline');
      onlineManager.setOnline(true);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });

      expect(result.current.isPaused).toBe(false);
      expect(synthetic.requests()).toHaveLength(0);

      // Nothing left the device, so nothing is unconfirmed: changed details are free to go with a fresh key.
      expect(await press(result.current.mutateAsync, OTHER_INPUT)).toMatchObject({ ok: true });
      expect(synthetic.requests()).toHaveLength(1);
      expect(synthetic.requests()[0]?.body).toMatchObject({ name: OTHER_INPUT.name });
    });

    it('proves the opening is still current at dispatch: a session swap after the press was claimed sends nothing', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      let swapSession = async () => {};
      const { result, moveTo } = await renderCreate(
        { userId, sessionId: 'session-1', client: synthetic.client },
        () => swapSession()
      );
      swapSession = () => moveTo({ userId, sessionId: 'session-2', client: synthetic.client });

      // Not inside an act scope: the swap made while the press waits has to commit before the press can dispatch.
      expectRefused(await startPress(result.current.mutateAsync), 'stale');

      expect(synthetic.requests()).toHaveLength(0);
    });

    it('proves the seller is still known at dispatch: a session that stops being ready after the press was claimed sends nothing', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      let loseSession = async () => {};
      const { result, moveTo } = await renderCreate(
        { userId, sessionId: 'session-1', client: synthetic.client },
        () => loseSession()
      );
      loseSession = () =>
        moveTo({ userId: undefined, sessionId: undefined, client: synthetic.client });

      // Not inside an act scope, as above.
      expect((await startPress(result.current.mutateAsync)).ok).toBe(false);

      expect(synthetic.requests()).toHaveLength(0);
    });

    it('proves the device is online at dispatch even when only the gap before dispatch lost the connection', async () => {
      const synthetic = createSyntheticFetch(created());
      const { result } = await renderCreate(
        { userId: freshSeller(), sessionId: null, client: synthetic.client },
        async () => onlineManager.setOnline(false)
      );

      expectRefused(await press(result.current.mutateAsync), 'offline');

      expect(synthetic.requests()).toHaveLength(0);
    });
  });

  describe('an unconfirmed create', () => {
    it('repeats only with the same details and the same key, and refuses changed details without sending', async () => {
      const synthetic = createSyntheticFetch(replayed());
      const rendered = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      await leaveUnconfirmed(rendered, synthetic);

      expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
      expect(synthetic.requests()).toHaveLength(1);

      expect(await press(rendered.result.current.mutateAsync)).toEqual({
        ok: true,
        replayed: true,
      });
      const [first, second] = synthetic.requests();
      expect(second).toEqual(first);
    });

    it.each([
      ['a timeout reply', () => failure(408, 'request_timeout')],
      ['a 500 reply', () => failure(500, 'internal_error')],
      ['a 503 reply', () => failure(503, 'service_unavailable')],
      ['an unreadable success reply', () => Response.json({ unexpected: true }, { status: 201 })],
      ['a reply outside the error envelope', () => Response.json({}, { status: 401 })],
      ['a forbidden reply', () => failure(403, 'forbidden')],
      ['a conflict reply', () => failure(409, 'idempotency_conflict')],
      ['a rate-limit reply', () => failure(429, 'rate_limited')],
    ])(
      'keeps the same key and halts changed details after a first request answered with %s',
      async (_label, makeAnswer) => {
        const synthetic = createSyntheticFetch(makeAnswer(), created());
        const rendered = await renderCreate({
          userId: freshSeller(),
          sessionId: null,
          client: synthetic.client,
        });

        expect((await press(rendered.result.current.mutateAsync)).ok).toBe(false);
        expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
        expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });

        const [first, second] = synthetic.requests();
        expect(synthetic.requests()).toHaveLength(2);
        expect(second?.key).toBe(first?.key);
      }
    );

    it.each([
      [401, 'unauthorized'],
      [403, 'plan_limit_reached'],
      [409, 'idempotency_conflict'],
      [429, 'rate_limited'],
      [422, 'validation_failed'],
      [400, 'malformed_request'],
      [500, 'internal_error'],
    ])(
      'never settles on a later %i %s for the same key: it keeps the key and halts changed details',
      async (status, code) => {
        const synthetic = createSyntheticFetch(created());
        const rendered = await renderCreate({
          userId: freshSeller(),
          sessionId: null,
          client: synthetic.client,
        });
        await leaveUnconfirmed(rendered, synthetic);

        // The second request for the key is answered with a rejection; it cannot prove the first one did not commit.
        synthetic.queue.unshift(failure(status, code));
        expect((await press(rendered.result.current.mutateAsync)).ok).toBe(false);
        expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
        expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });

        const keys = synthetic.requests().map(({ key }) => key);
        expect(keys).toHaveLength(3);
        expect(new Set(keys).size).toBe(1);
      }
    );

    it('stays halted when the first request was cancelled by leaving, and a later rejection cannot settle it', async () => {
      const synthetic = createSyntheticFetch('hold', failure(403, 'plan_limit_reached'), created());
      const userId = freshSeller();
      const first = await renderCreate({ userId, sessionId: null, client: synthetic.client });
      await act(async () => {
        void startPress(first.result.current.mutateAsync);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));
      await first.unmount();
      expect(synthetic.held[0]?.signal?.aborted).toBe(true);

      const second = await renderCreate({ userId, sessionId: null, client: synthetic.client });
      expect((await press(second.result.current.mutateAsync)).ok).toBe(false);
      expectRefused(await press(second.result.current.mutateAsync, OTHER_INPUT), 'halted');
      expect(await press(second.result.current.mutateAsync)).toMatchObject({ ok: true });

      const keys = synthetic.requests().map(({ key }) => key);
      expect(new Set(keys).size).toBe(1);
    });

    it.each([
      ['a replayed receipt', () => replayed()],
      ['a created receipt', () => created()],
    ])(
      'settles on %s, so the next create gets a new key and may change details',
      async (_label, makeReceipt) => {
        const synthetic = createSyntheticFetch(created());
        const rendered = await renderCreate({
          userId: freshSeller(),
          sessionId: null,
          client: synthetic.client,
        });
        await leaveUnconfirmed(rendered, synthetic);
        synthetic.queue.unshift(makeReceipt());

        expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });
        expect(await press(rendered.result.current.mutateAsync, OTHER_INPUT)).toMatchObject({
          ok: true,
        });

        const [first, second, third] = synthetic.requests();
        expect(second?.key).toBe(first?.key);
        expect(third?.key).not.toBe(first?.key);
      }
    );
  });

  describe('a proven pre-write rejection of the first request', () => {
    it.each([
      [400, 'malformed_request'],
      [401, 'unauthorized'],
      [403, 'plan_limit_reached'],
      [422, 'validation_failed'],
    ])('settles on %i %s, so changed details go out under a new key', async (status, code) => {
      const synthetic = createSyntheticFetch(failure(status, code), created());
      const { result } = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });

      expect((await press(result.current.mutateAsync)).ok).toBe(false);
      expect(await press(result.current.mutateAsync, OTHER_INPUT)).toMatchObject({ ok: true });

      const [first, second] = synthetic.requests();
      expect(second?.key).not.toBe(first?.key);
    });

    it.each([
      [401, 'unauthorized'],
      [422, 'validation_failed'],
    ])(
      'does not settle when a delayed %i %s arrives after a second attempt under the same key reached the network',
      async (status, code) => {
        const synthetic = createSyntheticFetch('hold', new TypeError('Network request failed'));
        const userId = freshSeller();
        const { result, moveTo } = await renderCreate({
          userId,
          sessionId: 'session-1',
          client: synthetic.client,
        });
        // The first request is still out when its opening is retired by a session change.
        const firstPress = startPress(result.current.mutateAsync);
        await waitFor(() => expect(synthetic.held).toHaveLength(1));
        await moveTo({ userId, sessionId: 'session-2', client: synthetic.client });

        // The same details go out again under the same key and the reply is lost, so that attempt may have committed.
        expect((await press(result.current.mutateAsync)).ok).toBe(false);
        expect(synthetic.requests()).toHaveLength(2);

        // Only now does the first request's definitive-looking rejection arrive.
        await act(async () => {
          synthetic.held[0]?.respond(failure(status, code));
          await firstPress;
        });

        // The intent was not cleared: changed details are halted and the same details repeat under the same key.
        expectRefused(await press(result.current.mutateAsync, OTHER_INPUT), 'halted');
        expect(synthetic.requests()).toHaveLength(2);
        synthetic.queue.push(replayed());
        expect(await press(result.current.mutateAsync)).toMatchObject({ ok: true });
        const [first, second, third] = synthetic.requests();
        expect(second?.key).toBe(first?.key);
        expect(third?.key).toBe(first?.key);
      }
    );
  });

  describe('identity: seller, session and client', () => {
    it('aborts a create when the session changes for the same seller, and never reports its late success', async () => {
      const synthetic = createSyntheticFetch('hold');
      const userId = freshSeller();
      const rendered = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: synthetic.client,
      });
      let outcome: Promise<Outcome> = Promise.resolve({ ok: true, replayed: false });
      await act(async () => {
        outcome = startPress(rendered.result.current.mutateAsync);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));

      await rendered.moveTo({ userId, sessionId: 'session-2', client: synthetic.client });
      expect(synthetic.held[0]?.signal?.aborted).toBe(true);
      let settled: Outcome | undefined;
      await act(async () => {
        synthetic.held[0]?.respond(created());
        settled = await outcome;
      });

      expectRefused(settled as Outcome, 'stale');
      expect(rendered.setQueryData).not.toHaveBeenCalled();
      expect(rendered.invalidate).not.toHaveBeenCalled();
      expect(rendered.queryClient.getQueryData([...WORKSPACES_QUERY_KEY, userId])).toBeUndefined();
    });

    it('refuses a raw press kept from the old session: zero requests under the new session', async () => {
      const synthetic = createSyntheticFetch(created());
      const userId = freshSeller();
      const rendered = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: synthetic.client,
      });
      const retainedPress = rendered.result.current.mutateAsync;

      await rendered.moveTo({ userId, sessionId: 'session-2', client: synthetic.client });

      expectRefused(await press(retainedPress), 'stale');
      expect(synthetic.requests()).toHaveLength(0);
      expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('refuses a raw press kept from the old client, and sends only through the new client', async () => {
      const oldFetch = createSyntheticFetch(created());
      const newFetch = createSyntheticFetch(created());
      const userId = freshSeller();
      const rendered = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: oldFetch.client,
      });
      const retainedPress = rendered.result.current.mutateAsync;

      await rendered.moveTo({ userId, sessionId: 'session-1', client: newFetch.client });

      expectRefused(await press(retainedPress), 'stale');
      expect(oldFetch.requests()).toHaveLength(0);
      expect(newFetch.requests()).toHaveLength(0);
      expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });
      expect(oldFetch.requests()).toHaveLength(0);
      expect(newFetch.requests()).toHaveLength(1);
    });

    it('keeps an unconfirmed create’s key across a same-seller session and client swap', async () => {
      const oldFetch = createSyntheticFetch();
      const newFetch = createSyntheticFetch(replayed());
      const userId = freshSeller();
      const rendered = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: oldFetch.client,
      });
      await leaveUnconfirmed(rendered, oldFetch);

      await rendered.moveTo({ userId, sessionId: 'session-2', client: newFetch.client });

      expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
      expect(await press(rendered.result.current.mutateAsync)).toMatchObject({
        ok: true,
        replayed: true,
      });
      expect(newFetch.requests()[0]).toEqual(oldFetch.requests()[0]);
    });

    it('survives seller A to B to A: A keeps its key and halt, B never sees them, and A’s old press stays dead', async () => {
      const synthetic = createSyntheticFetch();
      const sellerA = freshSeller();
      const sellerB = freshSeller();
      const rendered = await renderCreate({
        userId: sellerA,
        sessionId: 's-a',
        client: synthetic.client,
      });
      const oldPressForA = rendered.result.current.mutateAsync;
      await leaveUnconfirmed(rendered, synthetic);

      await rendered.moveTo({ userId: sellerB, sessionId: 's-b', client: synthetic.client });
      synthetic.queue.push(created());
      expect(await press(rendered.result.current.mutateAsync, OTHER_INPUT)).toMatchObject({
        ok: true,
      });

      await rendered.moveTo({ userId: sellerA, sessionId: 's-a', client: synthetic.client });
      expectRefused(await press(oldPressForA), 'stale');
      expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
      synthetic.queue.push(replayed());
      expect(await press(rendered.result.current.mutateAsync)).toMatchObject({ ok: true });

      const [firstForA, forB, againForA] = synthetic.requests();
      expect(synthetic.requests()).toHaveLength(3);
      expect(againForA).toEqual(firstForA);
      expect(forB?.key).not.toBe(firstForA?.key);
    });

    it('keeps the create halted when its receipt reached nobody, so changed details cannot make a second workspace', async () => {
      const synthetic = createSyntheticFetch('hold', replayed(), created());
      const userId = freshSeller();
      const rendered = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: synthetic.client,
      });
      let outcome: Promise<Outcome> = Promise.resolve({ ok: true, replayed: false });
      await act(async () => {
        outcome = startPress(rendered.result.current.mutateAsync);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));

      // The session swaps while the request is on its way, and the receipt still arrives.
      await rendered.moveTo({ userId, sessionId: 'session-2', client: synthetic.client });
      let settled: Outcome | undefined;
      await act(async () => {
        synthetic.held[0]?.respond(created());
        settled = await outcome;
      });
      expectRefused(settled as Outcome, 'stale');

      expectRefused(await press(rendered.result.current.mutateAsync, OTHER_INPUT), 'halted');
      expect(await press(rendered.result.current.mutateAsync)).toEqual({
        ok: true,
        replayed: true,
      });
      expect(await press(rendered.result.current.mutateAsync, OTHER_INPUT)).toMatchObject({
        ok: true,
      });

      const [first, second, third] = synthetic.requests();
      expect(synthetic.requests()).toHaveLength(3);
      expect(second).toEqual(first);
      expect(third?.key).not.toBe(first?.key);
    });

    it('shows nothing of the previous seller’s failure after the seller changes', async () => {
      const synthetic = createSyntheticFetch(failure(403, 'plan_limit_reached'));
      const rendered = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      await press(rendered.result.current.mutateAsync);
      await waitFor(() => expect(rendered.result.current.isError).toBe(true));

      await rendered.moveTo({ userId: freshSeller(), sessionId: null, client: synthetic.client });

      expect(rendered.result.current.isError).toBe(false);
      expect(rendered.result.current.error).toBeNull();
    });

    it('sends nothing, publishes nothing and reports nothing for a create that finishes after unmount', async () => {
      const synthetic = createSyntheticFetch('hold');
      const rendered = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      const retainedPress = rendered.result.current.mutateAsync;
      let outcome: Promise<Outcome> = Promise.resolve({ ok: true, replayed: false });
      await act(async () => {
        outcome = startPress(retainedPress);
      });
      await waitFor(() => expect(synthetic.held).toHaveLength(1));
      await rendered.unmount();

      let settled: Outcome | undefined;
      await act(async () => {
        synthetic.held[0]?.respond(created());
        settled = await outcome;
      });

      expectRefused(settled as Outcome, 'stale');
      expect(rendered.setQueryData).not.toHaveBeenCalled();
      expect(await press(retainedPress)).toMatchObject({ ok: false });
      expect(synthetic.requests()).toHaveLength(1);
    });

    it('refuses a raw press kept after unmount: zero requests', async () => {
      const synthetic = createSyntheticFetch(created());
      const rendered = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      const retainedPress = rendered.result.current.mutateAsync;

      await rendered.unmount();

      expectRefused(await press(retainedPress), 'stale');
      expect(synthetic.requests()).toHaveLength(0);
    });

    it('does not send a seller’s key to another seller', async () => {
      const synthetic = createSyntheticFetch(failure(403, 'plan_limit_reached'), created());
      const rendered = await renderCreate({
        userId: freshSeller(),
        sessionId: null,
        client: synthetic.client,
      });
      await press(rendered.result.current.mutateAsync);

      await rendered.moveTo({ userId: freshSeller(), sessionId: null, client: synthetic.client });
      await press(rendered.result.current.mutateAsync);

      const [first, second] = synthetic.requests();
      expect(second?.key).not.toBe(first?.key);
    });
  });

  it('offers only the guarded mutateAsync: no raw mutation callback that could send without a claim', async () => {
    const synthetic = createSyntheticFetch(created());
    const { result } = await renderCreate({
      userId: freshSeller(),
      sessionId: null,
      client: synthetic.client,
    });

    expect(result.current).not.toHaveProperty('mutate');
    expect(await press(result.current.mutateAsync)).toMatchObject({ ok: true });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(synthetic.requests()).toHaveLength(1);
  });

  it('does not dispatch an offline press, and reports the refusal to the caller instead of dropping it', async () => {
    const synthetic = createSyntheticFetch(created());
    const { result } = await renderCreate({
      userId: freshSeller(),
      sessionId: null,
      client: synthetic.client,
    });
    onlineManager.setOnline(false);

    expectRefused(await press(result.current.mutateAsync), 'offline');

    expect(synthetic.requests()).toHaveLength(0);
  });

  describe('a device timezone that changes between an unconfirmed create and its repeat', () => {
    const IST_INPUT: CreateWorkspaceRequest = { ...INPUT, timezone: 'Asia/Kolkata' };
    const NEW_YORK_INPUT: CreateWorkspaceRequest = { ...INPUT, timezone: 'America/New_York' };

    it('repeats the original complete body under the original key, never the changed timezone', async () => {
      const synthetic = createSyntheticFetch(new TypeError('Network request failed'), replayed());
      const userId = freshSeller();
      const { result, moveTo } = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: synthetic.client,
      });
      expect((await press(result.current.mutateAsync, IST_INPUT)).ok).toBe(false);

      // Same seller, new session: the screen is reopened and samples the timezone again.
      await moveTo({ userId, sessionId: 'session-2', client: synthetic.client });
      expect(await press(result.current.mutateAsync, NEW_YORK_INPUT)).toMatchObject({ ok: true });

      const [first, second] = synthetic.requests();
      expect(synthetic.requests()).toHaveLength(2);
      expect(second?.key).toBe(first?.key);
      expect(second?.body).toEqual(first?.body);
      expect(second?.body.timezone).toBe('Asia/Kolkata');
    });

    it('still halts changed business details, whatever the timezone', async () => {
      const synthetic = createSyntheticFetch(new TypeError('Network request failed'), created());
      const userId = freshSeller();
      const { result, moveTo } = await renderCreate({
        userId,
        sessionId: 'session-1',
        client: synthetic.client,
      });
      expect((await press(result.current.mutateAsync, IST_INPUT)).ok).toBe(false);
      await moveTo({ userId, sessionId: 'session-2', client: synthetic.client });

      expectRefused(
        await press(result.current.mutateAsync, { ...NEW_YORK_INPUT, name: OTHER_INPUT.name }),
        'halted'
      );
      expectRefused(
        await press(result.current.mutateAsync, { ...IST_INPUT, name: OTHER_INPUT.name }),
        'halted'
      );

      expect(synthetic.requests()).toHaveLength(1);
    });
  });
});
