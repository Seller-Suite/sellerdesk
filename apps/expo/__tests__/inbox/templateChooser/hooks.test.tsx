import { createApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import {
  useApprovedTemplates,
  useSelectionDelivery,
  useTemplateAccessVisit,
} from '@/inbox/templateChooser/hooks';
import { RetiredVisitError } from '@/inbox/templateChooser/utils';

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const CHANNEL = '22222222-2222-4222-8222-222222222222';
const SCOPE = 'visit-scope';
const TARGET = {
  consumerId: 'composer-1',
  conversationId: 'conversation-1',
  openingId: 'opening-1',
};
const SELECTION = { channelId: CHANNEL, name: 'test_only_greeting', language: 'en' };

// The synthetic API behind the real transport: it counts every request and can hold or fail a reply.
const server = {
  requests: [] as URL[],
  next: undefined as (() => Promise<Response>) | undefined,
};

// Build the reply of one page; the first page always has a next page.
function page(cursor: string | null) {
  return Response.json({
    channel: { id: CHANNEL, type: 'whatsapp', status: 'connected' },
    items: [],
    cursor,
    languages: [],
    lastSyncedAt: null,
  });
}

// Answer every request with a page unless a test queued a one-off reply.
async function serve(input: RequestInfo | URL) {
  server.requests.push(new URL(String(input)));
  const queued = server.next;
  server.next = undefined;
  return queued ? queued() : page(server.requests.length === 1 ? 'abc' : null);
}

let mockTransport = createApiClient('http://api.test', { fetch: serve });
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: () => mockTransport,
}));

// A fresh query cache per test with a backoff long enough to retire a visit while a retry waits.
function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 150 } } });
  return function Wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

// A visit and its template query together, as the chooser mounts them.
function useHarness({ ready }: { ready: boolean }) {
  const visit = useTemplateAccessVisit(SCOPE, ready);
  const loaded = useApprovedTemplates({
    scopeKey: SCOPE,
    workspaceId: WORKSPACE,
    channelId: CHANNEL,
    search: '',
    enabled: true,
    visit,
  });
  // Read what the tests assert during render, so the query re-renders the harness when it changes.
  const { data, error, isError } = loaded.query;
  return { visit, ...loaded, data, error, isError };
}

beforeEach(() => {
  server.requests = [];
  server.next = undefined;
  mockTransport = createApiClient('http://api.test', { fetch: serve });
});

describe('template query callbacks against a live visit', () => {
  it('control: refetch and next page dispatch while the visit is live', async () => {
    const { result } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    await act(async () => {
      await result.current.fetchNextPage();
    });
    expect(server.requests).toHaveLength(2);
    await act(async () => {
      await result.current.refetch();
    });
    expect(server.requests.length).toBeGreaterThan(2);
  });

  it('retained refetch, next page and raw query functions dispatch nothing once the visit is retired', async () => {
    const { result, rerender } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(result.current.data?.pages).toHaveLength(1));
    const retained = result.current;
    await rerender({ ready: false });
    const before = server.requests.length;
    await act(async () => {
      await retained.refetch();
      await retained.fetchNextPage();
      await retained.query.refetch();
      await retained.query.fetchNextPage();
    });
    expect(server.requests).toHaveLength(before);
  });

  it('does not dispatch a retry that was waiting when the visit was retired', async () => {
    server.next = async () => Response.json({ error: { code: 'internal_error' } }, { status: 500 });
    const { result, rerender } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(server.requests).toHaveLength(1));
    await rerender({ ready: false });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(server.requests).toHaveLength(1);
    expect(result.current.data).toBeUndefined();
  });

  it('does not accept a reply that arrives after the visit was retired', async () => {
    let release: () => void = () => undefined;
    server.next = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(page(null));
      });
    const { result, rerender } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(server.requests).toHaveLength(1));
    await rerender({ ready: false });
    await act(async () => {
      release();
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(RetiredVisitError);
    expect(result.current.data).toBeUndefined();
  });

  it('ignores a refusal that belongs to an earlier generation of the visit', async () => {
    let release: () => void = () => undefined;
    server.next = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(Response.json({ error: { code: 'forbidden' } }, { status: 403 }));
      });
    const { result, rerender } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(server.requests).toHaveLength(1));
    await rerender({ ready: false });
    await rerender({ ready: true });
    await act(async () => {
      release();
    });
    expect(result.current.visit.refusal).toBeNull();
    expect(result.current.visit.isCurrent()).toBe(true);
  });

  it('latches a refusal of the current generation and then retires every callback', async () => {
    server.next = async () => Response.json({ error: { code: 'forbidden' } }, { status: 403 });
    const { result } = await renderHook(useHarness, {
      wrapper: wrapper(),
      initialProps: { ready: true },
    });
    await waitFor(() => expect(result.current.visit.refusal).not.toBeNull());
    expect(result.current.visit.isCurrent()).toBe(false);
    const before = server.requests.length;
    await act(async () => {
      await result.current.refetch();
      await result.current.fetchNextPage();
    });
    expect(server.requests).toHaveLength(before);
  });
});

describe('selection delivery', () => {
  // A visit plus the delivery for one callback, as the chooser mounts them.
  function useDelivery({
    ready,
    onSelect,
  }: {
    ready: boolean;
    onSelect: (selection: typeof SELECTION, target: typeof TARGET) => void;
  }) {
    const visit = useTemplateAccessVisit(SCOPE, ready);
    return useSelectionDelivery(visit, onSelect, TARGET);
  }

  it('delivers to the latest registered callback with the target', async () => {
    const first = jest.fn();
    const latest = jest.fn();
    const { result, rerender } = await renderHook(useDelivery, {
      wrapper: wrapper(),
      initialProps: { ready: true, onSelect: first },
    });
    await rerender({ ready: true, onSelect: latest });
    expect(result.current(SELECTION)).toBe(true);
    expect(latest).toHaveBeenCalledWith(SELECTION, TARGET);
    expect(first).not.toHaveBeenCalled();
  });

  it('delivers nothing once the visit is retired, and again only to a fresh registration', async () => {
    const onSelect = jest.fn();
    const { result, rerender } = await renderHook(useDelivery, {
      wrapper: wrapper(),
      initialProps: { ready: true, onSelect },
    });
    const retained = result.current;
    await rerender({ ready: false, onSelect });
    expect(retained(SELECTION)).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('delivers nothing after the consumer unmounts, even from a retained function', async () => {
    const onSelect = jest.fn();
    const { result, unmount } = await renderHook(useDelivery, {
      wrapper: wrapper(),
      initialProps: { ready: true, onSelect },
    });
    const retained = result.current;
    await unmount();
    expect(retained(SELECTION)).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
