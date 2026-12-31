import { createApiClient } from '@repo/api-client';

export const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
export const CHANNEL_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const OTHER_CHANNEL_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MEMBER_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

/** A synthetic conversation row; the name is the only thing the harness renders. */
export function conversation(name: string, channelId = CHANNEL_ID) {
  return {
    id: `00000000-0000-4000-8000-${String(Math.abs(hash(name)))
      .padStart(12, '0')
      .slice(0, 12)}`,
    channelId,
    channelType: 'whatsapp',
    contact: {
      id: `99999999-9999-4999-8999-${String(Math.abs(hash(name)))
        .padStart(12, '0')
        .slice(0, 12)}`,
      displayName: name,
      handle: null,
      phone: null,
    },
    customer: null,
    status: 'open',
    needsAction: false,
    needsActionReason: null,
    unreadCount: 0,
    sortAt: '2026-01-01T00:00:00.000Z',
    lastMessagePreview: null,
    lastMessageKind: null,
    lastMessageDirection: null,
    version: 1,
  };
}

/** A deterministic small hash so the same name always yields the same synthetic ids. */
function hash(text: string) {
  let value = 7;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) % 999_999_999;
  return value;
}

export const COUNTS = {
  all: 1,
  unread: 0,
  needsAction: 0,
  resolved: 0,
  currentMemberId: MEMBER_ID,
};

export type PendingRequest = {
  method: string;
  url: string;
  /** The JSON body a POST carried, parsed; undefined when there was none. */
  body: Record<string, unknown> | undefined;
  path: string;
  params: Record<string, string>;
  respond: (body: unknown, status?: number) => void;
};

/** A controllable synthetic transport: every request waits until a test answers it. */
export function createTransport({ ignoreAbort = false }: { ignoreAbort?: boolean } = {}) {
  const pending: PendingRequest[] = [];
  const fetchMock = jest.fn(
    (input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((resolve, reject) => {
        const url = new URL(String(input));
        const raw = typeof init?.body === 'string' ? init.body : undefined;
        pending.push({
          method: (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase(),
          url: url.toString(),
          body: raw === undefined ? undefined : (JSON.parse(raw) as Record<string, unknown>),
          path: url.pathname,
          params: Object.fromEntries(url.searchParams),
          respond: (body, status = 200) => resolve(Response.json(body, { status })),
        });
        if (!ignoreAbort)
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
      })
  );
  return { pending, fetchMock, client: createApiClient('http://api.test', { fetch: fetchMock }) };
}

/** Answers a pending request with a page of named conversations. */
export function answerPage(request: PendingRequest, names: string[], cursor: string | null = null) {
  request.respond({ items: names.map((name) => conversation(name)), cursor, counts: COUNTS });
}
