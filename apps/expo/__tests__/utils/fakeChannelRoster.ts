import type { InboxChannelRosterItem } from '@repo/contracts';

import { uuid, type RecordedCall, type createFakeInbox } from './fakeInboxServer';

type FakeInbox = ReturnType<typeof createFakeInbox>;
type Answer = { ok: boolean; status: number; json: () => Promise<unknown> };
type ListInput = {
  param: { workspaceId: string };
  query?: { channelId?: string };
  json?: { channelId?: string };
};

/** Builds one synthetic roster channel; the defaults describe a connected WhatsApp channel. */
export function buildRosterChannel(
  n: number,
  overrides: Partial<InboxChannelRosterItem> = {}
): InboxChannelRosterItem {
  return {
    id: uuid(n),
    type: 'whatsapp',
    displayName: `TEST-ONLY Shop ${n}`,
    status: 'connected',
    ...overrides,
  };
}

const answer = (status: number, body: unknown): Answer => ({
  ok: status < 400,
  status,
  json: async () => body,
});

/**
 * Adds the read-only channel roster to a fake inbox. The roster has its own recorded calls, holds and injected failures; the
 * conversation list and the private search are wrapped only so that a `channelId` filter keeps rows of that channel, as the real
 * routes do. Nothing else of the fake inbox changes.
 */
export function withChannelRoster(
  fake: FakeInbox,
  initial: Record<string, InboxChannelRosterItem[]>,
  { pageSize = 50 }: { pageSize?: number } = {}
) {
  const rosters = new Map(Object.entries(initial));
  const calls: RecordedCall[] = [];
  let failure: { status: number; code: string; count: number } | undefined;
  let network = 0;
  let held: Promise<void> | undefined;
  // Makes the next roster reads answer with a status and error code, like the real route.
  const failNext = (status: number, code: string, count = 1) => {
    failure = { status, code, count };
  };
  // Makes the next roster reads fail as a network outage does.
  const networkFailNext = (count = 1) => {
    network = count;
  };
  // Holds the next roster read until the returned function runs.
  const hold = () => {
    let release = () => {};
    held = new Promise<void>((resolve) => (release = resolve));
    return release;
  };
  const channels = {
    $get: async ({
      param,
      query,
    }: {
      param: { workspaceId: string };
      query: { limit?: string; cursor?: string };
    }) => {
      const { workspaceId } = param;
      calls.push({ kind: 'channels', workspaceId, ...query });
      if (held) {
        const wait = held;
        held = undefined;
        await wait;
      }
      if (network > 0) {
        network -= 1;
        throw new TypeError('Network request failed');
      }
      if (failure && failure.count > 0) {
        failure.count -= 1;
        return answer(failure.status, { error: { code: failure.code, message: 'Failed' } });
      }
      const all = rosters.get(workspaceId);
      if (!all)
        return answer(404, { error: { code: 'workspace_not_found', message: 'Not found' } });
      const start = query.cursor ? Number(query.cursor) : 0;
      const limit = Math.min(Number(query.limit ?? pageSize), pageSize);
      const next = start + limit < all.length ? String(start + limit) : null;
      return answer(200, {
        workspaceId,
        items: all.slice(start, start + limit),
        cursor: next,
      });
    },
  };
  // Keeps only the rows of the requested channel in a list or search answer.
  const keepChannel =
    (read: (input: never, options?: never) => Promise<unknown>) =>
    async (input: ListInput, options?: unknown) => {
      const response = (await read(input as never, options as never)) as Answer;
      const channelId = input.query?.channelId ?? input.json?.channelId;
      if (!channelId || !response.ok) return response;
      const body = (await response.json()) as { items: { channelId: string }[] };
      return answer(200, {
        ...body,
        items: body.items.filter((item) => item.channelId === channelId),
      });
    };
  const workspace = fake.client.api.workspaces[':workspaceId'];
  const inbox = workspace.inbox;
  const client = {
    api: {
      workspaces: {
        ':workspaceId': {
          ...workspace,
          inbox: {
            ...inbox,
            channels,
            search: { $post: keepChannel(inbox.search.$post) },
            conversations: {
              ...inbox.conversations,
              $get: keepChannel(inbox.conversations.$get),
            },
          },
        },
      },
    },
  };
  return {
    client,
    calls,
    failNext,
    networkFailNext,
    hold,
    setRoster: (workspaceId: string, next: InboxChannelRosterItem[]) =>
      rosters.set(workspaceId, next),
    callsOf: (kind: string) => [...fake.calls, ...calls].filter((call) => call.kind === kind),
  };
}
