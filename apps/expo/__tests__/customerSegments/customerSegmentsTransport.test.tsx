import { ApiClientProvider, createApiClient, createCustomerSegmentClient } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Dimensions } from 'react-native';
import type { PropsWithChildren } from 'react';

import { CustomerSegmentsRoute } from '@/customerSegments/customerSegmentsRoute';
import {
  CustomerSegmentsEntryAction,
  CustomerSegmentsHost,
} from '@/customerSegments/customerSegmentsHost';
import type { SegmentOnlineProof } from '@/customerSegments/access';
import { TEST_MEMBERS_PAGE, TEST_TAGS_PAGE, TEST_TAG_ID } from '../utils/customerSegmentFixtures';

const WORKSPACE = '00000000-0000-4000-8000-000000007001';
const MEMBER = '00000000-0000-4000-8000-000000000900';
const VIP_ROW = { name: 'TEST-ONLY VIP, 2 customers' };
const REFUSAL = 'You do not have access to customer segments in this workspace.';
let mockUser: string | undefined;
let mockSession: string;
let mockRefetching: boolean;
let mockReady: boolean;
let mockWorkspace = { id: WORKSPACE, permissions: ['inbox.read'] };

// Observe the actual callbacks passed to real rendered components; RNTL 14 exposes only host
// elements, so these wrappers preserve real layout/events while allowing retained-handler tests.
const mockTagListRender = jest.fn();
const mockButtonRender = jest.fn();
jest.mock('@/customerSegments/segmentTagList', () => {
  const actual = jest.requireActual<typeof import('@/customerSegments/segmentTagList')>(
    '@/customerSegments/segmentTagList'
  );
  return {
    ...actual,
    SegmentTagList: (props: Parameters<typeof actual.SegmentTagList>[0]) => {
      mockTagListRender(props);
      return <actual.SegmentTagList {...props} />;
    },
  };
});
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual<typeof import('@repo/ui')>('@repo/ui');
  return {
    ...actual,
    Button: (props: Parameters<typeof actual.Button>[0]) => {
      mockButtonRender(props);
      return <actual.Button {...props} />;
    },
  };
});

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: () => ({
      data: mockUser
        ? { user: { id: mockUser }, session: { id: mockSession, userId: mockUser } }
        : undefined,
      isPending: !mockUser,
      isRefetching: mockRefetching,
      error: null,
    }),
  },
}));
jest.mock('@/shell/workspaceContext', () => ({
  useWorkspaceContext: () => ({ selectedWorkspace: mockWorkspace, isSelectionReady: mockReady }),
}));

function createOnlinePort(initial = true) {
  let online = initial;
  const listeners = new Set<() => void>();
  const proof: SegmentOnlineProof = {
    read: () => online,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    proof,
    set(value: boolean) {
      online = value;
      listeners.forEach((listener) => listener());
    },
  };
}

function capability(workspaceId = WORKSPACE, memberId = MEMBER) {
  return {
    workspaceId,
    memberId,
    permissions: ['inbox.read'],
    currency: 'INR',
    canCreateOrder: false,
    canCreateProduct: false,
    canAdjustStock: false,
  };
}

function heldResponse() {
  let release: (value: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

/** Uses the actual Hono typed capability wrapper and the actual segmentation POST/Zod client against synthetic fetch only. */
function setup() {
  const actor = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    Response.json(capability())
  );
  const segment = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async (input) =>
    Response.json(String(input).endsWith('/tags') ? TEST_TAGS_PAGE : TEST_MEMBERS_PAGE)
  );
  const api = createApiClient('https://synthetic.invalid', { fetch: actor });
  let currentApi = api;
  const client = createCustomerSegmentClient('https://synthetic.invalid', { fetch: segment });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const online = createOnlinePort();
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={currentApi}>
        <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
          {children}
        </ThemeModeProvider>
      </ApiClientProvider>
    </QueryClientProvider>
  );
  const route = () => <CustomerSegmentsRoute client={client} onlineProof={online.proof} />;
  return {
    actor,
    segment,
    api,
    client,
    queryClient,
    online,
    wrapper,
    route,
    replaceApi(next: typeof api) {
      currentApi = next;
    },
  };
}

beforeEach(() => {
  mockTagListRender.mockClear();
  mockButtonRender.mockClear();
  onlineManager.setOnline(true);
  mockUser = 'test-user';
  mockSession = 'test-session';
  mockRefetching = false;
  mockReady = true;
  mockWorkspace = { id: WORKSPACE, permissions: ['inbox.read'] };
  const size = { width: 390, height: 844, scale: 1, fontScale: 1 };
  Dimensions.set({ window: size, screen: size });
});

it('waits for actual member proof before POST reads; exact counts, masked phone and opaque search body only', async () => {
  const t = setup();
  const held = heldResponse();
  t.actor.mockReturnValueOnce(held.promise);
  const view = await render(t.route(), { wrapper: t.wrapper });
  await waitFor(() => expect(t.actor).toHaveBeenCalledTimes(1));
  expect(t.segment).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
  await act(async () => held.release(Response.json(capability())));
  await fireEvent.press(await screen.findByRole('button', VIP_ROW));
  await screen.findByText('TEST-ONLY Asha Buyer');
  expect(screen.getByLabelText('Matching customers: 2')).toBeTruthy();
  expect(screen.getByText('Phone ending 0001')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Search segment customers'), 'Asha');
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
  await waitFor(() => expect(t.segment).toHaveBeenCalledTimes(3));
  for (const [url, init] of t.segment.mock.calls) {
    expect(String(url)).not.toContain('?');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
  }
  expect(JSON.parse(String(t.segment.mock.calls[2]?.[1]?.body))).toEqual({
    expectedMemberId: MEMBER,
    tagId: TEST_TAG_ID,
    search: 'Asha',
  });
  expect(
    JSON.stringify(
      t.queryClient
        .getQueryCache()
        .getAll()
        .map((entry) => entry.queryKey)
    )
  ).not.toMatch(/Asha|test-session|test-user|000000007001/);
  await view.unmount();
  t.queryClient.clear();
});

it('never queries member proof or segments without authoritative online readiness, and clears old visible data while offline', async () => {
  const t = setup();
  const view = await render(<CustomerSegmentsRoute client={t.client} />, { wrapper: t.wrapper });
  expect(t.actor).not.toHaveBeenCalled();
  expect(t.segment).not.toHaveBeenCalled();
  await view.rerender(t.route());
  await screen.findByRole('button', VIP_ROW);
  await act(async () => t.online.set(false));
  expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
  expect(t.queryClient.getQueriesData({ queryKey: ['customer-segments'] })).toHaveLength(0);
  expect(t.actor).toHaveBeenCalledTimes(1);
  expect(t.segment).toHaveBeenCalledTimes(1);
  await act(async () => t.online.set(true));
  await screen.findByRole('button', VIP_ROW);
  expect(t.actor).toHaveBeenCalledTimes(2);
  expect(t.segment).toHaveBeenCalledTimes(2);
  await view.unmount();
  t.queryClient.clear();
});

it('shares refusal across concurrent same-auth mounts, with isolated cache partitions and no late stale success', async () => {
  const t = setup();
  const first = heldResponse();
  t.segment.mockReturnValueOnce(first.promise);
  const view = await render(
    <>
      {t.route()}
      {t.route()}
    </>,
    { wrapper: t.wrapper }
  );
  await waitFor(() => expect(t.segment).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('button', VIP_ROW)).toBeTruthy();
  const keys = t.queryClient
    .getQueryCache()
    .findAll({ queryKey: ['customer-segments'] })
    .map((entry) => entry.queryKey[1]);
  expect(new Set(keys).size).toBe(2);
  await act(async () =>
    first.release(
      Response.json(
        { error: { code: 'forbidden', message: 'TEST-ONLY hidden reason' } },
        { status: 403 }
      )
    )
  );
  await waitFor(() => expect(screen.getAllByText(REFUSAL)).toHaveLength(2));
  expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
  expect(t.queryClient.getQueriesData({ queryKey: ['customer-segments'] })).toHaveLength(0);
  expect(screen.queryByText(/hidden reason/)).toBeNull();
  await view.unmount();
  t.queryClient.clear();
});

it('latches a late same-auth denial across a null readiness gap and never allows a re-bound member to expose data', async () => {
  const t = setup();
  const first = heldResponse();
  t.segment.mockReturnValueOnce(first.promise);
  const view = await render(t.route(), { wrapper: t.wrapper });
  await waitFor(() => expect(t.segment).toHaveBeenCalledTimes(1));
  mockUser = undefined;
  await view.rerender(t.route());
  await act(async () =>
    first.release(
      Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY' } }, { status: 403 })
    )
  );
  mockUser = 'test-user';
  await view.rerender(t.route());
  expect(await screen.findByText(REFUSAL)).toBeTruthy();
  expect(t.segment).toHaveBeenCalledTimes(1);
  mockSession = 'new-session';
  await view.rerender(t.route());
  await screen.findByRole('button', VIP_ROW);
  await act(async () => t.online.set(false));
  t.actor.mockResolvedValueOnce(
    Response.json(capability(WORKSPACE, '00000000-0000-4000-8000-000000000901'))
  );
  await act(async () => t.online.set(true));
  expect(await screen.findByText(REFUSAL)).toBeTruthy();
  expect(t.segment).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', VIP_ROW)).toBeNull();
  await view.unmount();
  t.queryClient.clear();
});

it('retires the old online stretch even if offline and online occur within one React act', async () => {
  const t = setup();
  const old = heldResponse();
  t.segment.mockReturnValueOnce(old.promise);
  const view = await render(t.route(), { wrapper: t.wrapper });
  await waitFor(() => expect(t.segment).toHaveBeenCalledTimes(1));
  await act(async () => {
    t.online.set(false);
    t.online.set(true);
  });
  await screen.findByRole('button', VIP_ROW);
  await act(async () =>
    old.release(
      Response.json({
        ...TEST_TAGS_PAGE,
        items: [{ ...TEST_TAGS_PAGE.items[0], name: 'RETIRED TAG' }],
      })
    )
  );
  expect(t.actor).toHaveBeenCalledTimes(2);
  expect(t.segment).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('RETIRED TAG')).toBeNull();
  expect(
    JSON.stringify(t.queryClient.getQueriesData({ queryKey: ['customer-segments'] }))
  ).not.toContain('RETIRED TAG');
  await view.unmount();
  t.queryClient.clear();
});

it('conceals all private rows during capability revalidation and rejects a retained row action before the next render', async () => {
  const t = setup();
  const view = await render(t.route(), { wrapper: t.wrapper });
  await screen.findByRole('button', VIP_ROW);
  const select = mockTagListRender.mock.calls.at(-1)?.[0].onSelect as
    ((tagId: string) => void) | undefined;
  if (typeof select !== 'function') throw new Error('Expected actual tag selection handler');
  const retainedPress = () => select(TEST_TAG_ID);
  const pending = heldResponse();
  t.actor.mockReturnValueOnce(pending.promise);
  let work: Promise<void> | undefined;
  await act(async () => {
    work = t.queryClient.refetchQueries({ queryKey: ['customer-segment-actor-proof'] });
    retainedPress();
  });
  expect(t.segment).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(t.actor).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(screen.queryByRole('button', VIP_ROW)).toBeNull());
  await act(async () => {
    pending.release(Response.json(capability()));
    await work;
  });
  await screen.findByRole('button', VIP_ROW);
  expect(t.segment).toHaveBeenCalledTimes(2);
  await act(async () => retainedPress());
  expect(t.segment).toHaveBeenCalledTimes(2);
  await view.unmount();
  t.queryClient.clear();
});

it('native host without approved online proof renders unavailable and dispatches no actual typed reads', async () => {
  const t = setup();
  const view = await render(<CustomerSegmentsHost />, { wrapper: t.wrapper });
  expect(
    screen.getByText('Customer segments are unavailable until a current connection is confirmed.')
  ).toBeTruthy();
  expect(t.actor).not.toHaveBeenCalled();
  expect(t.segment).not.toHaveBeenCalled();
  await view.unmount();
  t.queryClient.clear();
});

it('staged directory action only uses the newest current connectivity and navigation registration', async () => {
  const t = setup();
  const open = jest.fn();
  const view = await render(
    <CustomerSegmentsEntryAction onlineProof={t.online.proof} onOpen={open} />,
    { wrapper: t.wrapper }
  );
  screen.getByRole('button', { name: 'Customer segments' });
  const old = mockButtonRender.mock.calls
    .filter(([entry]) => entry.label === 'Customer segments')
    .at(-1)?.[0].onPress as (() => void) | undefined;
  if (typeof old !== 'function') throw new Error('Expected actual directory action handler');
  await act(async () => {
    t.online.set(false);
    t.online.set(true);
    old();
  });
  expect(open).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Customer segments' }));
  expect(open).toHaveBeenCalledTimes(1);
  expect(t.actor).not.toHaveBeenCalled();
  expect(t.segment).not.toHaveBeenCalled();
  await view.unmount();
  await act(async () => old());
  expect(open).toHaveBeenCalledTimes(1);
  t.queryClient.clear();
});

it('retires the same-auth visit when the actual root API client is replaced, ignoring its late denial', async () => {
  const t = setup();
  const old = heldResponse();
  t.segment.mockReturnValueOnce(old.promise);
  const view = await render(t.route(), { wrapper: t.wrapper });
  await waitFor(() => expect(t.segment).toHaveBeenCalledTimes(1));
  const replacement = jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(async () =>
    Response.json(capability())
  );
  t.replaceApi(createApiClient('https://replacement.synthetic.invalid', { fetch: replacement }));
  await view.rerender(t.route());
  await screen.findByRole('button', VIP_ROW);
  expect(replacement).toHaveBeenCalledTimes(1);
  expect(t.segment).toHaveBeenCalledTimes(2);
  await act(async () =>
    old.release(
      Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY' } }, { status: 403 })
    )
  );
  expect(screen.getByRole('button', VIP_ROW)).toBeTruthy();
  expect(screen.queryByText(REFUSAL)).toBeNull();
  await view.unmount();
  t.queryClient.clear();
});

it('sends the original proved member with each read and latches the server denial if that member was replaced', async () => {
  const t = setup();
  const view = await render(t.route(), { wrapper: t.wrapper });
  await screen.findByRole('button', VIP_ROW);
  // The synthetic server now has a different current member B, but the staged host still holds A.
  const memberB = '00000000-0000-4000-8000-000000000901';
  t.segment.mockImplementationOnce(async (_url, init) => {
    const expected = JSON.parse(String(init?.body)).expectedMemberId;
    expect(expected).toBe(MEMBER);
    return expected === memberB
      ? Response.json(TEST_MEMBERS_PAGE)
      : Response.json({ error: { code: 'forbidden', message: 'TEST-ONLY' } }, { status: 403 });
  });
  await fireEvent.press(screen.getByRole('button', VIP_ROW));
  expect(await screen.findByText(REFUSAL)).toBeTruthy();
  expect(screen.queryByText('TEST-ONLY Asha Buyer')).toBeNull();
  expect(t.segment).toHaveBeenCalledTimes(2);
  await view.unmount();
  t.queryClient.clear();
});
