import { AppState } from 'react-native';
import {
  WindowState,
  type InboxConversationDetail,
  type InboxConversationListItem,
  type InboxCounts,
  type InboxMessage,
} from '@repo/contracts';

// Synthetic, in-memory stand-in for the inbox read API. It follows the real routes' filters, paging and error envelope.
export const SYNTHETIC_PHONE = '+919999999999';
export const MEMBER_ID = uuid(900);
const EXPECTED_MEMBER_HEADER = 'X-Expected-Member-Id';

type ConversationRecord = {
  item: InboxConversationListItem;
  messages: InboxMessage[];
  forcedUnread: boolean;
};

export type RecordedCall = { kind: string; workspaceId: string; [key: string]: unknown };

// A valid version-4 UUID for a number, so the contract schemas accept every fixture id.
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

// Builds a conversation row; the defaults describe one unread WhatsApp message from an unnamed customer.
export function buildConversation(
  n: number,
  overrides: Partial<InboxConversationListItem> = {}
): InboxConversationListItem {
  return {
    id: uuid(n),
    channelId: uuid(100),
    channelType: 'whatsapp',
    contact: { id: uuid(200 + n), displayName: null, handle: null, phone: SYNTHETIC_PHONE },
    customer: null,
    status: 'open',
    needsAction: true,
    needsActionReason: 'customer_waiting',
    unreadCount: 1,
    sortAt: '2026-12-30T10:00:00.000Z',
    lastMessagePreview: 'Hello there',
    lastMessageKind: 'text',
    lastMessageDirection: 'incoming',
    version: 1,
    ...overrides,
  };
}

// Builds a text message for a conversation.
export function buildMessage(
  n: number,
  conversationId: string,
  overrides: Partial<InboxMessage> = {}
): InboxMessage {
  return {
    id: uuid(1000 + n),
    conversationId,
    version: 1,
    clientMessageId: null,
    origin: 'customer',
    kind: 'text',
    direction: 'incoming',
    content: `Message ${n}`,
    contentTruncated: false,
    isPrivate: false,
    isDeleted: false,
    senderMemberId: null,
    providerCreatedAt: `2026-12-30T10:0${n % 10}:00.000Z`,
    deliveryStatus: null,
    deliveryError: null,
    retryEligible: false,
    partialDelivery: false,
    sendAbandoned: false,
    ...overrides,
  };
}

function reply(status: number, body: unknown) {
  return { ok: status < 400, status, json: async () => body };
}

function failure(status: number, code: string) {
  return reply(status, { error: { code, message: 'Failed' } });
}

type Injected = { count: number; status: number; code: string } | { count: number; network: true };

// The fake server and the Hono-shaped client the app's fetchers call.
export function createFakeInbox({ pageSize }: { pageSize?: number } = {}) {
  const workspaces = new Map<string, ConversationRecord[]>();
  const calls: RecordedCall[] = [];
  const failures = new Map<string, Injected>();
  const holds = new Map<string, Promise<void>>();
  const forcedCursors = new Map<string, string>();
  // The member the server resolves this session to; a read that names another member is refused as the real routes refuse it.
  let serverMemberId = MEMBER_ID;
  // What the write-capabilities answer grants; the inbox proof needs inbox.read.
  let capabilityPermissions: string[] = ['inbox.read', 'inbox.reply'];
  type CallOptions = { headers?: Record<string, string> };
  // Records the member a read named and refuses it when it is not the member the server resolved.
  function checkExpectedMember(options: CallOptions | undefined) {
    const named = options?.headers?.[EXPECTED_MEMBER_HEADER];
    calls[calls.length - 1]!.expectedMemberId = named;
    if (named !== undefined && named.toLowerCase() !== serverMemberId.toLowerCase())
      return failure(404, 'workspace_not_found');
    return undefined;
  }

  // Makes the next calls of one kind answer with a status and error code, like the real routes do.
  function failNext(kind: string, count = 1, status = 404, code = 'not_found') {
    failures.set(kind, { count, status, code });
  }
  // Makes the next calls of one kind fail as a network outage does, with no response at all.
  function networkFailNext(kind: string, count = 1) {
    failures.set(kind, { count, network: true });
  }
  // Holds the next call of one kind until the returned function runs, so a test controls when a response lands.
  function hold(kind: string) {
    let release = () => {};
    holds.set(kind, new Promise<void>((resolve) => (release = resolve)));
    return release;
  }
  // Makes every later page of one kind that has more rows carry this cursor, as a looping server would.
  function forceCursor(kind: string, cursor: string) {
    forcedCursors.set(kind, cursor);
  }
  // Applies a hold and an injected failure to a call; a returned response replaces the real answer.
  async function intercept(kind: string) {
    const held = holds.get(kind);
    if (held) {
      holds.delete(kind);
      await held;
    }
    const injected = failures.get(kind);
    if (!injected || injected.count <= 0) return undefined;
    failures.set(kind, { ...injected, count: injected.count - 1 });
    if ('network' in injected) throw new TypeError('Network request failed');
    return failure(injected.status, injected.code);
  }
  function addConversation(
    workspaceId: string,
    record: Partial<ConversationRecord> & { item: InboxConversationListItem }
  ) {
    const list = workspaces.get(workspaceId) ?? [];
    list.push({ messages: [], forcedUnread: false, ...record });
    workspaces.set(workspaceId, list);
  }
  function countsFor(records: ConversationRecord[]): InboxCounts {
    return {
      all: records.length,
      unread: records.filter((r) => r.item.unreadCount > 0).length,
      needsAction: records.filter((r) => r.item.needsAction).length,
      resolved: records.filter((r) => r.item.status === 'resolved').length,
      currentMemberId: serverMemberId,
    };
  }
  function find(workspaceId: string, conversationId: string) {
    return workspaces.get(workspaceId)?.find((r) => r.item.id === conversationId);
  }

  type ListQuery = {
    tab?: string;
    q?: string;
    cursor?: string;
    limit?: string | number;
    from?: string;
    to?: string;
    channelId?: string;
  };

  // Answers one page of a workspace's conversations for a list or a search, filtered by tab, plain dates and any search term.
  function pageOf(workspaceId: string, query: ListQuery, kind: string) {
    const records = workspaces.get(workspaceId);
    if (!records) return failure(404, 'workspace_not_found');
    const matches = records
      .filter((r) => {
        if (query.tab === 'unread') return r.item.unreadCount > 0;
        if (query.tab === 'needs_action') return r.item.needsAction;
        if (query.tab === 'resolved') return r.item.status === 'resolved';
        return true;
      })
      // Plain dates: from is included and to is excluded, compared on the row's calendar date.
      .filter((r) => !query.from || r.item.sortAt.slice(0, 10) >= query.from)
      .filter((r) => !query.to || r.item.sortAt.slice(0, 10) < query.to)
      .filter(
        (r) =>
          !query.q ||
          (r.item.lastMessagePreview ?? '').toLowerCase().includes(query.q.toLowerCase())
      )
      .sort((a, b) => b.item.sortAt.localeCompare(a.item.sortAt));
    const start = query.cursor ? Number(query.cursor) : 0;
    const limit = Math.min(Number(query.limit ?? 25), pageSize ?? Infinity);
    const page = matches.slice(start, start + limit);
    const natural = start + limit < matches.length ? String(start + limit) : null;
    const next = natural && (forcedCursors.get(kind) ?? natural);
    return reply(200, { items: page.map((r) => r.item), cursor: next, counts: countsFor(records) });
  }

  const listConversations = async (
    {
      param,
      query,
    }: {
      param: { workspaceId: string };
      query: ListQuery;
    },
    options?: CallOptions
  ) => {
    const { workspaceId } = param;
    calls.push({ kind: 'list', workspaceId, ...query });
    const wrongMember = checkExpectedMember(options);
    if (wrongMember) return wrongMember;
    const injected = await intercept('list');
    if (injected) return injected;
    return pageOf(workspaceId, query, 'list');
  };

  // The private search: the term arrives only in the JSON body, and the call is recorded with that body.
  const searchConversations = async (
    {
      param,
      json,
    }: {
      param: { workspaceId: string };
      json: ListQuery;
    },
    options?: CallOptions
  ) => {
    const { workspaceId } = param;
    calls.push({ kind: 'search', workspaceId, ...json });
    const wrongMember = checkExpectedMember(options);
    if (wrongMember) return wrongMember;
    const injected = await intercept('search');
    if (injected) return injected;
    return pageOf(workspaceId, json, 'search');
  };

  const getConversation = async (
    {
      param,
    }: {
      param: { workspaceId: string; conversationId: string };
    },
    options?: CallOptions
  ) => {
    calls.push({ kind: 'detail', ...param });
    const wrongMember = checkExpectedMember(options);
    if (wrongMember) return wrongMember;
    const injected = await intercept('detail');
    if (injected) return injected;
    const record = find(param.workspaceId, param.conversationId);
    if (!record)
      return failure(
        404,
        workspaces.has(param.workspaceId) ? 'conversation_not_found' : 'workspace_not_found'
      );
    const detail: InboxConversationDetail = {
      ...record.item,
      lastReadMessageId: null,
      forcedUnread: record.forcedUnread,
      needsActionManual: false,
      window: { state: WindowState.OPEN, expiresAt: '2026-12-31T10:00:00.000Z' },
    };
    return reply(200, detail);
  };

  const listTimeline = async (
    {
      param,
      query,
    }: {
      param: { workspaceId: string; conversationId: string };
      query: { cursor?: string; limit?: string };
    },
    options?: CallOptions
  ) => {
    calls.push({ kind: 'timeline', ...param, ...query });
    const wrongMember = checkExpectedMember(options);
    if (wrongMember) return wrongMember;
    const injected = await intercept('timeline');
    if (injected) return injected;
    const record = find(param.workspaceId, param.conversationId);
    if (!record)
      return failure(
        404,
        workspaces.has(param.workspaceId) ? 'conversation_not_found' : 'workspace_not_found'
      );
    const newestFirst = [...record.messages].reverse();
    const start = query.cursor ? Number(query.cursor) : 0;
    const limit = Number(query.limit ?? 30);
    const page = newestFirst.slice(start, start + limit);
    const next = start + limit < newestFirst.length ? String(start + limit) : null;
    return reply(200, {
      items: page.map((message) => ({ kind: 'message', message })),
      cursor: next,
    });
  };

  const markRead = async (
    {
      param,
      json,
    }: {
      param: { workspaceId: string; conversationId: string };
      json: { source: string; throughMessageId?: string };
    },
    options?: CallOptions
  ) => {
    calls.push({ kind: 'read', ...param, ...json });
    const mismatch = checkExpectedMember(options);
    if (mismatch) return mismatch;
    const injected = await intercept('read');
    if (injected) return injected;
    const record = find(param.workspaceId, param.conversationId);
    if (!record)
      return failure(
        404,
        workspaces.has(param.workspaceId) ? 'conversation_not_found' : 'workspace_not_found'
      );
    record.item = { ...record.item, unreadCount: 0 };
    record.forcedUnread = false;
    return reply(200, { id: record.item.id });
  };

  // Applies one seller command to a thread the way the server does: a status change, or an unread mark that leaves one unread.
  const applyCommand = async (
    kind: 'status' | 'unread',
    param: { workspaceId: string; conversationId: string },
    json?: { status: 'open' | 'resolved' },
    options?: CallOptions
  ) => {
    calls.push({ kind, ...param, ...json });
    const mismatch = checkExpectedMember(options);
    if (mismatch) return mismatch;
    const injected = await intercept(kind);
    if (injected) return injected;
    const record = find(param.workspaceId, param.conversationId);
    if (!record)
      return failure(
        404,
        workspaces.has(param.workspaceId) ? 'conversation_not_found' : 'workspace_not_found'
      );
    if (kind === 'status') record.item = { ...record.item, status: json!.status };
    else {
      record.item = { ...record.item, unreadCount: Math.max(1, record.item.unreadCount) };
      record.forcedUnread = true;
    }
    return reply(200, { id: record.item.id });
  };
  const setStatus = (
    args: {
      param: { workspaceId: string; conversationId: string };
      json: { status: 'open' | 'resolved' };
    },
    options?: CallOptions
  ) => applyCommand('status', args.param, args.json, options);
  const markUnread = (
    args: { param: { workspaceId: string; conversationId: string } },
    options?: CallOptions
  ) => applyCommand('unread', args.param, undefined, options);

  // The member proof: who the server says this session is in the workspace, and what that member may do.
  const getWriteCapabilities = async ({ param }: { param: { workspaceId: string } }) => {
    calls.push({ kind: 'capabilities', workspaceId: param.workspaceId });
    const injected = await intercept('capabilities');
    if (injected) return injected;
    if (!workspaces.has(param.workspaceId)) return failure(404, 'workspace_not_found');
    return reply(200, {
      workspaceId: param.workspaceId,
      memberId: serverMemberId,
      currency: 'INR',
      permissions: capabilityPermissions,
      canCreateOrder: false,
      canCreateProduct: false,
      canAdjustStock: false,
    });
  };

  const client = {
    api: {
      workspaces: {
        ':workspaceId': {
          'write-capabilities': { $get: getWriteCapabilities },
          inbox: {
            search: { $post: searchConversations },
            conversations: {
              $get: listConversations,
              ':conversationId': {
                $get: getConversation,
                timeline: { $get: listTimeline },
                read: { $post: markRead },
                status: { $post: setStatus },
                unread: { $post: markUnread },
              },
            },
          },
        },
      },
    },
  };

  return {
    client,
    calls,
    workspaces,
    addConversation,
    failNext,
    forceCursor,
    networkFailNext,
    hold,
    serverMemberId: () => serverMemberId,
    setServerMember: (id: string) => {
      serverMemberId = id;
    },
    setCapabilityPermissions: (permissions: string[]) => {
      capabilityPermissions = permissions;
    },
    callsOf: (kind: string) => calls.filter((call) => call.kind === kind),
  };
}

// Jest's React Native mock leaves AppState.currentState unset, so a test states the app state it wants.
export function setAppState(state: 'active' | 'background') {
  Object.defineProperty(AppState, 'currentState', {
    value: state,
    configurable: true,
    writable: true,
  });
}
