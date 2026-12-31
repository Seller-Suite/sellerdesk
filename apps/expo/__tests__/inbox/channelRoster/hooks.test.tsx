import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import { type PropsWithChildren } from 'react';

import { useInboxChannelRoster, type InboxChannelRosterParams } from '@/inbox/channelRoster';

import { buildRosterChannel, withChannelRoster } from '../../utils/fakeChannelRoster';
import { createFakeInbox, uuid } from '../../utils/fakeInboxServer';

const WORKSPACE_A = uuid(7001);
const WORKSPACE_B = uuid(7002);
const KEY_PREFIX = ['inbox', 'user-1', WORKSPACE_A, 1, 'channels'] as const;

/** A visit whose current/refused state the test controls. */
function createVisit(state = { refused: false, current: true }) {
  return {
    state,
    visit: {
      get refused() {
        return state.refused;
      },
      isCurrent: () => state.current && !state.refused,
      refuse: jest.fn(() => {
        state.refused = true;
      }),
    },
  };
}

/** Builds a wrapper around one stable QueryClient, so a rerender never swaps the cache. */
function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

type Setup = {
  rosters?: Record<string, ReturnType<typeof buildRosterChannel>[]>;
  pageSize?: number;
  // Holds the first roster read before the hook mounts, so the loading state can be observed without racing the answer.
  holdInitialRead?: boolean;
};

// Mounts the reader over a fake roster for workspace A, with the visit and the query cache the test controls.
async function setup({ rosters, pageSize, holdInitialRead }: Setup = {}) {
  const fake = withChannelRoster(
    createFakeInbox(),
    rosters ?? { [WORKSPACE_A]: [buildRosterChannel(1), buildRosterChannel(2)] },
    { pageSize }
  );
  const releaseInitial = holdInitialRead ? fake.hold() : () => {};
  const { visit, state } = createVisit();
  const queryClient = new QueryClient();
  const initial: InboxChannelRosterParams = {
    client: fake.client as never,
    workspaceId: WORKSPACE_A,
    keyPrefix: KEY_PREFIX,
    visit,
    ready: true,
  };
  const hook = await renderHook((props: InboxChannelRosterParams) => useInboxChannelRoster(props), {
    initialProps: initial,
    wrapper: createWrapper(queryClient),
  });
  return { fake, visit, state, queryClient, initial, releaseInitial, ...hook };
}

describe('useInboxChannelRoster', () => {
  it('reads the roster once, asks for the largest page, and reports ready with the server order', async () => {
    const { result, fake, releaseInitial } = await setup({ holdInitialRead: true });
    await waitFor(() => expect(fake.calls).toHaveLength(1));
    // The read is held, so nothing has been answered: still loading, with no channels yet.
    expect(result.current.status).toBe('loading');
    expect(result.current.channels).toEqual([]);
    await act(async () => releaseInitial());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.channels.map((channel) => channel.id)).toEqual([uuid(1), uuid(2)]);
    expect(result.current.truncated).toBe(false);
    expect(fake.calls).toEqual([{ kind: 'channels', workspaceId: WORKSPACE_A, limit: '50' }]);
  });

  it('follows the cursor across pages without duplicates', async () => {
    const channels = [1, 2, 3, 4, 5].map((n) => buildRosterChannel(n));
    const { result, fake } = await setup({ rosters: { [WORKSPACE_A]: channels }, pageSize: 2 });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.channels).toEqual(channels);
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[1]).toMatchObject({ cursor: '2' });
  });

  it('stops at the page cap, marks the list truncated and never follows a fifth page', async () => {
    const channels = Array.from({ length: 10 }, (_, index) => buildRosterChannel(index + 1));
    const { result, fake } = await setup({ rosters: { [WORKSPACE_A]: channels }, pageSize: 1 });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.channels).toHaveLength(4);
    expect(result.current.truncated).toBe(true);
    expect(fake.calls).toHaveLength(4);
  });

  it('reports empty for a workspace with no channels', async () => {
    const { result } = await setup({ rosters: { [WORKSPACE_A]: [] } });
    await waitFor(() => expect(result.current.status).toBe('empty'));
    expect(result.current.channels).toEqual([]);
  });

  it('reads nothing while not ready and starts when it becomes ready', async () => {
    const { result, fake, rerender, initial } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    fake.calls.length = 0;
    await rerender({ ...initial, ready: false });
    expect(result.current.status).toBe('idle');
    expect(result.current.channels).toEqual([]);
    expect(fake.calls).toHaveLength(0);
    await rerender({ ...initial, ready: true });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(fake.calls).toHaveLength(1);
  });

  it('shows an error without retrying by itself, and retries only when asked', async () => {
    const { result, fake } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    fake.networkFailNext();
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.channels).toEqual([]);
    expect(fake.calls).toHaveLength(2);
    await act(async () => result.current.retry());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(fake.calls).toHaveLength(3);
  });

  it.each([
    [401, 'unauthorized'],
    [403, 'forbidden'],
    [404, 'workspace_not_found'],
  ])('latches the visit and shows nothing on a %i refusal', async (status, code) => {
    const { fake, visit, result } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    fake.failNext(status, code);
    await act(async () => result.current.refresh());
    await waitFor(() => expect(visit.refuse).toHaveBeenCalled());
    await waitFor(() => expect(result.current.status).toBe('idle'));
    expect(result.current.channels).toEqual([]);
  });

  it('does not latch the visit for a server error', async () => {
    const { fake, visit, result } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    fake.failNext(500, 'internal_error');
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(visit.refuse).not.toHaveBeenCalled();
  });

  it('fails closed when the answer names another workspace', async () => {
    const { fake, queryClient, visit } = await setup();
    const real = fake.client.api.workspaces[':workspaceId'].inbox.channels.$get;
    fake.client.api.workspaces[':workspaceId'].inbox.channels.$get = async (input) => {
      const response = await real(input);
      const body = (await response.json()) as object;
      return { ...response, json: async () => ({ ...body, workspaceId: WORKSPACE_B }) };
    };
    const { result } = await renderHook(
      () =>
        useInboxChannelRoster({
          client: fake.client as never,
          workspaceId: WORKSPACE_A,
          keyPrefix: ['inbox', 'other', WORKSPACE_A, 2, 'channels'],
          visit,
          ready: true,
        }),
      { wrapper: createWrapper(queryClient) }
    );
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.channels).toEqual([]);
  });

  it('fails closed on a channel repeated across pages', async () => {
    const channels = [buildRosterChannel(1), buildRosterChannel(2), buildRosterChannel(1)];
    const { result } = await setup({ rosters: { [WORKSPACE_A]: channels }, pageSize: 2 });
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.channels).toEqual([]);
  });

  it('reads nothing while the visit is not current', async () => {
    const fake = withChannelRoster(createFakeInbox(), { [WORKSPACE_A]: [buildRosterChannel(1)] });
    const { visit } = createVisit({ refused: false, current: false });
    const { result } = await renderHook(
      () =>
        useInboxChannelRoster({
          client: fake.client as never,
          workspaceId: WORKSPACE_A,
          keyPrefix: KEY_PREFIX,
          visit,
          ready: true,
        }),
      { wrapper: createWrapper(new QueryClient()) }
    );
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(fake.calls).toHaveLength(0);
    expect(result.current.channels).toEqual([]);
  });

  it('never shows a late answer from a retired epoch (workspace A then B)', async () => {
    const { result, fake, rerender, initial } = await setup({
      rosters: {
        [WORKSPACE_A]: [buildRosterChannel(1, { displayName: 'A channel' })],
        [WORKSPACE_B]: [buildRosterChannel(2, { displayName: 'B channel' })],
      },
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const release = fake.hold();
    await act(async () => result.current.refresh());
    await rerender({
      ...initial,
      workspaceId: WORKSPACE_B,
      keyPrefix: ['inbox', 'user-1', WORKSPACE_B, 1, 'channels'],
    });
    await waitFor(() =>
      expect(result.current.channels.map((c) => c.displayName)).toEqual(['B channel'])
    );
    await act(async () => release());
    expect(result.current.channels.map((c) => c.displayName)).toEqual(['B channel']);
  });

  it('still latches the visit when a retired read ends in a refusal', async () => {
    const { result, fake, visit, rerender, initial } = await setup({
      rosters: {
        [WORKSPACE_A]: [buildRosterChannel(1)],
        [WORKSPACE_B]: [buildRosterChannel(2)],
      },
    });
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const release = fake.hold();
    await act(async () => result.current.refresh());
    await rerender({
      ...initial,
      workspaceId: WORKSPACE_B,
      keyPrefix: ['inbox', 'user-1', WORKSPACE_B, 1, 'channels'],
    });
    fake.failNext(403, 'forbidden');
    await act(async () => release());
    await waitFor(() => expect(visit.refuse).toHaveBeenCalled());
  });

  it('does nothing from a callback kept after unmount', async () => {
    const { result, fake, unmount } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const keptRefresh = result.current.refresh;
    await unmount();
    const before = fake.calls.length;
    await act(async () => keptRefresh());
    expect(fake.calls.length).toBe(before);
  });

  it('hides everything once the visit is refused elsewhere', async () => {
    const { result, state, rerender, initial } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    state.refused = true;
    await rerender({ ...initial });
    expect(result.current.status).toBe('idle');
    expect(result.current.channels).toEqual([]);
  });
});

describe('useInboxChannelRoster settled proof', () => {
  it('reports loading and no token while a fresh read is in flight, with the old choices kept only for the chip', async () => {
    const { result, fake } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const first = result.current.token;
    expect(first).toBeDefined();
    expect(result.current.currentToken()).toBe(first);

    const release = fake.hold();
    await act(async () => result.current.refresh());
    await waitFor(() => expect(fake.calls).toHaveLength(2));
    await waitFor(() => expect(result.current.status).toBe('loading'));
    expect(result.current.token).toBeUndefined();
    expect(result.current.currentToken()).toBeUndefined();
    expect(result.current.channels).toHaveLength(2);

    await act(async () => release());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.token).toBeDefined();
    expect(result.current.token).not.toBe(first);
    expect(result.current.currentToken()).toBe(result.current.token);
  });

  it('shows the roster that dropped a channel only after the fresh read settles', async () => {
    const { result, fake } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const old = result.current;
    fake.setRoster(WORKSPACE_A, [buildRosterChannel(2)]);
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.channels).toHaveLength(1));
    expect(result.current.status).toBe('ready');
    // The view kept from before the refresh no longer vouches for itself.
    expect(old.currentToken()).not.toBe(old.token);
  });

  it('has no token while the read failed, was retired, or the visit is no longer current', async () => {
    const { result, fake, state } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const view = result.current;
    state.current = false;
    expect(view.currentToken()).toBeUndefined();
    state.current = true;
    fake.networkFailNext();
    await act(async () => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.token).toBeUndefined();
    expect(result.current.currentToken()).toBeUndefined();
  });

  it('reports loading, not stale choices, when the read is paused offline', async () => {
    const { result, rerender, initial } = await setup();
    await waitFor(() => expect(result.current.status).toBe('ready'));
    const before = result.current;
    await rerender({ ...initial, ready: false });
    expect(result.current.status).toBe('idle');
    expect(result.current.token).toBeUndefined();
    expect(before.currentToken()).toBeUndefined();
  });
});
