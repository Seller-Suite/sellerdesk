import { ApiClientProvider } from '@repo/api-client';
import { permissionsForRole, WorkspaceRole } from '@repo/contracts';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { startTransition } from 'react';
import { Pressable, Text } from 'react-native';

import { ERASURE_IMPACT_STRINGS } from '../../src/customerPrivacy/constants';
import { CustomerErasureImpactReview } from '../../src/customerPrivacy/customerErasureImpactReview';
import type { CustomerPrivacyTarget } from '../../src/customerPrivacy/types';
import { usePrivateReadVisit } from '../../src/customerPrivacy/usePrivateReadVisit';
import {
  createFakeApi,
  createTestQueryClient,
  errorResponse,
  jsonResponse,
  type FakeApi,
} from '../utils/fakeApi';
import { SECOND_USER_ID, USER_ID, WORKSPACE_ID } from '../utils/orderFixtures';

// Records every Refresh handler the review renders, so a test can press an old one after the visit moved on.
const mockRefreshHandlers: (() => void)[] = [];
const mockCommittedOrderCounts: string[] = [];
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const React = jest.requireActual('react');
  return {
    ...actual,
    Text: (props: { testID?: string; children?: unknown }) => {
      React.useLayoutEffect(() => {
        if (props.testID === 'erasure-impact-count-orders') {
          mockCommittedOrderCounts.push(String(props.children));
        }
      });
      return React.createElement(actual.Text, props);
    },
    Button: (props: { label: string; onPress?: () => void }) => {
      if (props.label === 'Refresh' && props.onPress) mockRefreshHandlers.push(props.onPress);
      return React.createElement(actual.Button, props);
    },
  };
});

const CUSTOMER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_CUSTOMER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PATH = `/api/workspaces/${WORKSPACE_ID}/customer-privacy/${CUSTOMER_ID}/erasure-impact`;
const COUNTS = {
  orders: 2,
  shippingSnapshots: 2,
  orderNotes: 1,
  internalNotes: 0,
  orderLineSnapshots: 5,
  paymentEntries: 3,
  paymentReferences: 1,
};
const ZERO = Object.fromEntries(Object.keys(COUNTS).map((key) => [key, 0])) as typeof COUNTS;
const preview = (counts = COUNTS) => ({
  counts,
  orderHistoryBlocksErasure: counts.orders > 0,
  execution: 'not_supported',
  financialRetentionPolicy: 'unresolved',
});
const withOrders = (orders: number) => preview({ ...ZERO, orders });
const NEVER = () => new Promise<Response>(() => undefined);

/** A target for a signed-in admin with a settled session; tests override one field at a time. */
function target(patch: Partial<CustomerPrivacyTarget> = {}): CustomerPrivacyTarget {
  return {
    userId: USER_ID,
    sessionId: 'session-a',
    sessionUserId: USER_ID,
    workspaceId: WORKSPACE_ID,
    permissions: permissionsForRole(WorkspaceRole.ADMIN),
    customerId: CUSTOMER_ID,
    ready: true,
    ...patch,
  };
}

/** A promise a test settles by hand, to model an answer that arrives after the visit changed. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

type HarnessProps = {
  api: FakeApi;
  queryClient: QueryClient;
  current: CustomerPrivacyTarget;
  onAccessLost?: (error: unknown) => void;
};

/** The review inside the providers; rerendering it with another api models a new client or session. */
function Harness({ api, queryClient, current, onAccessLost }: HarnessProps) {
  return (
    <QueryClientProvider client={queryClient}>
      <ApiClientProvider client={api.client}>
        <CustomerErasureImpactReview target={current} onAccessLost={onAccessLost} />
      </ApiClientProvider>
    </QueryClientProvider>
  );
}

/** Renders the harness and returns a function that rerenders it with changed props. */
async function mount(props: Partial<HarnessProps> & { api: FakeApi }) {
  const queryClient = props.queryClient ?? createTestQueryClient();
  const base: HarnessProps = { queryClient, current: target(), ...props };
  const rendered = await render(<Harness {...base} />);
  return {
    queryClient,
    unmount: rendered.unmount,
    update: (next: Partial<HarnessProps>) => rendered.rerender(<Harness {...base} {...next} />),
  };
}

/** How many cached reviews still hold an answer; an empty shell the observer keeps for a disabled read holds none. */
const cachedReviews = (queryClient: QueryClient) =>
  queryClient
    .getQueryCache()
    .findAll({ queryKey: ['customer-privacy'] })
    .filter((query) => query.state.data !== undefined).length;
const ordersCount = () => screen.queryByTestId('erasure-impact-count-orders');

describe('CustomerErasureImpactReview', () => {
  beforeEach(() => {
    mockRefreshHandlers.length = 0;
  });

  it('shows a loading placeholder while the counts are read', async () => {
    const api = createFakeApi(NEVER);
    await mount({ api });
    expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
    expect(api.requests).toEqual([expect.objectContaining({ method: 'GET', path: PATH })]);
  });

  it('shows the actual counts, the block, the unresolved retention policy and no way to erase', async () => {
    const api = createFakeApi(() => jsonResponse(preview()));
    await mount({ api });
    await waitFor(() => expect(screen.getByTestId('erasure-impact-review')).toBeOnTheScreen());
    for (const [key, value] of Object.entries(COUNTS)) {
      expect(screen.getByTestId(`erasure-impact-count-${key}`)).toHaveTextContent(String(value));
    }
    expect(screen.getByTestId('erasure-impact-blocking')).toHaveTextContent(
      ERASURE_IMPACT_STRINGS.blocked(2)
    );
    expect(screen.getByTestId('erasure-impact-not-supported')).toHaveTextContent(
      ERASURE_IMPACT_STRINGS.notSupported
    );
    expect(screen.getByTestId('erasure-impact-retention')).toHaveTextContent(
      ERASURE_IMPACT_STRINGS.retention
    );
    expect(screen.getByText(ERASURE_IMPACT_STRINGS.countsOnly)).toBeOnTheScreen();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByText(/erase now|delete|confirm erasure|anonymi[sz]e/i)).toBeNull();
    expect(screen.queryByText(CUSTOMER_ID)).toBeNull();
    expect(api.requests).toHaveLength(1);
  });

  it('names the product SellerSet, never SellerDesk, in everything it displays', () => {
    const copy = JSON.stringify(
      Object.values(ERASURE_IMPACT_STRINGS).map((value) =>
        typeof value === 'function' ? value(1) : value
      )
    );
    expect(copy).toContain('SellerSet');
    expect(copy).not.toMatch(/SellerDesk/i);
  });

  it('says one order in the singular and states that zero counts do not permit erasure', async () => {
    const single = await mount({ api: createFakeApi(() => jsonResponse(withOrders(1))) });
    await waitFor(() =>
      expect(screen.getByTestId('erasure-impact-blocking')).toHaveTextContent(
        ERASURE_IMPACT_STRINGS.blocked(1)
      )
    );
    await single.unmount();
    await mount({ api: createFakeApi(() => jsonResponse(preview(ZERO))) });
    await waitFor(() =>
      expect(screen.getByTestId('erasure-impact-blocking')).toHaveTextContent(
        ERASURE_IMPACT_STRINGS.notBlocked
      )
    );
  });

  it.each([WorkspaceRole.MODERATOR, WorkspaceRole.AGENT])(
    'sends nothing and says so for a %s',
    async (role) => {
      const api = createFakeApi(() => jsonResponse(preview()));
      await mount({ api, current: target({ permissions: permissionsForRole(role) }) });
      expect(screen.getByText(ERASURE_IMPACT_STRINGS.noPermission)).toBeOnTheScreen();
      expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
      expect(api.requests).toHaveLength(0);
    }
  );

  it.each([
    ['no user', { userId: '' }],
    ['no session', { sessionId: '' }],
    ['no session user', { sessionUserId: '' }],
    ['a session that belongs to another user', { sessionUserId: SECOND_USER_ID }],
    ['a blank session', { sessionId: '  ' }],
    ['no workspace', { workspaceId: '' }],
    ['no customer', { customerId: '' }],
  ])('sends nothing and shows no counts for a target with %s', async (_name, patch) => {
    const api = createFakeApi(() => jsonResponse(preview()));
    await mount({ api, current: target(patch) });
    expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    expect(api.requests).toHaveLength(0);
  });

  it('sends nothing while the session is not ready, however the rest of the target looks', async () => {
    const api = createFakeApi(() => jsonResponse(preview()));
    const view = await mount({ api, current: target({ ready: false }) });
    expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
    await view.update({
      current: target({ ready: false, permissions: permissionsForRole(WorkspaceRole.AGENT) }),
    });
    expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
  });

  it.each([
    [403, 'forbidden', ERASURE_IMPACT_STRINGS.forbidden],
    [404, 'not_found', ERASURE_IMPACT_STRINGS.notFound],
    [401, 'unauthorized', ERASURE_IMPACT_STRINGS.unauthorized],
  ])(
    'on a first-read %s tells the host once, offers no retry and keeps nothing',
    async (status, code, message) => {
      const api = createFakeApi(() => errorResponse(status, code, 'SERVER-TEXT-MUST-NOT-SHOW'));
      const onAccessLost = jest.fn();
      const view = await mount({ api, onAccessLost });
      await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
      expect(screen.getByText(message)).toBeOnTheScreen();
      expect(screen.queryByText('SERVER-TEXT-MUST-NOT-SHOW')).toBeNull();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.retry)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(onAccessLost.mock.calls[0]![0]).toMatchObject({ status });
      await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
      expect(api.requests).toHaveLength(1);
    }
  );

  it('retries a network failure on request and recovers', async () => {
    let failing = true;
    const api = createFakeApi(() => {
      if (failing) throw new TypeError('Network request failed');
      return jsonResponse(preview());
    });
    await mount({ api });
    await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
    expect(screen.getByText(ERASURE_IMPACT_STRINGS.network)).toBeOnTheScreen();
    failing = false;
    await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.retry));
    await waitFor(() => expect(screen.getByTestId('erasure-impact-review')).toBeOnTheScreen());
    expect(api.requests).toHaveLength(2);
  });

  it('refuses a malformed or over-sharing answer instead of showing it', async () => {
    const api = createFakeApi(() =>
      jsonResponse({ ...preview(), customerName: 'TEST-ONLY Leaked Name' })
    );
    await mount({ api });
    await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
    expect(screen.getByText(ERASURE_IMPACT_STRINGS.unknown)).toBeOnTheScreen();
    expect(screen.queryByText(/Leaked Name/)).toBeNull();
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
  });

  it('refreshes on demand with a new read, and a failed refresh hides the old counts', async () => {
    let step = 0;
    const api = createFakeApi(() => {
      step += 1;
      if (step === 3) throw new TypeError('Network request failed');
      return jsonResponse(withOrders(step === 1 ? 1 : 3));
    });
    await mount({ api });
    await waitFor(() => expect(ordersCount()).toHaveTextContent('1'));
    await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('3'));
    await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
    await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
    expect(ordersCount()).toBeNull();
    expect(api.requests).toHaveLength(3);
  });

  describe('a new visit shares nothing with the last', () => {
    it('same user, new session (relogin): old counts are hidden at once and never read, even while the new read is pending', async () => {
      let reads = 0;
      const api = createFakeApi(() => {
        reads += 1;
        return reads === 1 ? jsonResponse(withOrders(2)) : NEVER();
      });
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      // The same client keeps serving, but the session is a new one: a fresh visit with its own read.
      await view.update({ current: target({ sessionId: 'session-b' }) });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.refresh)).toBeNull();
      expect(api.requests).toHaveLength(2);
      expect(cachedReviews(view.queryClient)).toBe(0);
    });

    it('same user, new session whose read fails: the old counts do not come back', async () => {
      let reads = 0;
      const api = createFakeApi(() => {
        reads += 1;
        if (reads === 2) throw new TypeError('Network request failed');
        return jsonResponse(withOrders(2));
      });
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      await view.update({ current: target({ sessionId: 'session-b' }) });
      await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
      expect(ordersCount()).toBeNull();
    });

    it('same user and session, new client: old counts are hidden, the old client is not asked, the new one is', async () => {
      const first = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api: first });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const secondApi = createFakeApi(NEVER);
      await view.update({ api: secondApi });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(secondApi.requests).toEqual([expect.objectContaining({ method: 'GET', path: PATH })]);
      expect(first.requests).toHaveLength(1);
    });

    it('a new client that errors never falls back to the old client’s counts', async () => {
      const first = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api: first });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      await view.update({ api: createFakeApi(() => errorResponse(500, 'internal_error')) });
      await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
      expect(ordersCount()).toBeNull();
    });

    it('a different user, customer or role starts a fresh read and drops every earlier answer', async () => {
      // Every read is held until the test settles it, so "pending" is a fixed state and not a race with a fast fake.
      const held = [deferred<Response>(), deferred<Response>(), deferred<Response>()];
      const api = createFakeApi(() => held[api.requests.length - 1]!.promise);
      const OTHER_PATH = PATH.replace(CUSTOMER_ID, OTHER_CUSTOMER_ID);
      const view = await mount({ api });
      expect(api.requests).toEqual([expect.objectContaining({ method: 'GET', path: PATH })]);
      expect(ordersCount()).toBeNull();
      held[0]!.resolve(jsonResponse(withOrders(2)));
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));

      await view.update({ current: target({ customerId: OTHER_CUSTOMER_ID }) });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(api.requests).toHaveLength(2);
      expect(api.requests[1]).toEqual(expect.objectContaining({ method: 'GET', path: OTHER_PATH }));
      held[1]!.resolve(jsonResponse(withOrders(7)));
      await waitFor(() => expect(ordersCount()).toHaveTextContent('7'));

      await view.update({
        current: target({ userId: SECOND_USER_ID, sessionUserId: SECOND_USER_ID }),
      });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(api.requests).toHaveLength(3);
      expect(api.requests[2]).toEqual(expect.objectContaining({ method: 'GET', path: PATH }));
      held[2]!.resolve(jsonResponse(withOrders(5)));
      await waitFor(() => expect(ordersCount()).toHaveTextContent('5'));
      expect(api.requests).toHaveLength(3);
      expect(cachedReviews(view.queryClient)).toBe(1);
    });

    it('a downgrade to a role without the permission sends nothing and wipes the cached counts', async () => {
      const api = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      await view.update({
        current: target({ permissions: permissionsForRole(WorkspaceRole.AGENT) }),
      });
      expect(screen.getByText(ERASURE_IMPACT_STRINGS.noPermission)).toBeOnTheScreen();
      expect(ordersCount()).toBeNull();
      expect(api.requests).toHaveLength(1);
      await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
    });
  });

  describe('readiness', () => {
    it('hides the counts and drops the cache when readiness is lost, and reads fresh when it returns', async () => {
      const fresh = deferred<Response>();
      let reads = 0;
      const api = createFakeApi(() => {
        reads += 1;
        return reads === 1 ? jsonResponse(withOrders(2)) : fresh.promise;
      });
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      await view.update({ current: target({ ready: false }) });
      expect(ordersCount()).toBeNull();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.refresh)).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(cachedReviews(view.queryClient)).toBe(0);
      expect(api.requests).toHaveLength(1);
      await view.update({ current: target({ ready: true }) });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(api.requests).toHaveLength(2);
      fresh.resolve(jsonResponse(withOrders(4)));
      await waitFor(() => expect(ordersCount()).toHaveTextContent('4'));
    });

    it('does not accept an answer that arrives after readiness was lost and returned', async () => {
      const late = deferred<Response>();
      const answers = [late.promise, Promise.resolve(jsonResponse(withOrders(2)))];
      const api = createFakeApi(() => answers.shift() ?? NEVER());
      const view = await mount({ api });
      await view.update({ current: target({ ready: false }) });
      await view.update({ current: target({ ready: true }) });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      late.resolve(jsonResponse(withOrders(9)));
      await waitFor(() => expect(api.requests).toHaveLength(2));
      expect(ordersCount()).toHaveTextContent('2');
    });

    it('a refusal that arrives after readiness was lost still latches the same visit', async () => {
      const late = deferred<Response>();
      const api = createFakeApi(() => late.promise);
      const onAccessLost = jest.fn();
      const view = await mount({ api, onAccessLost });
      await view.update({ current: target({ ready: false }), onAccessLost });
      late.resolve(errorResponse(403, 'forbidden'));
      await waitFor(() => expect(onAccessLost).toHaveBeenCalledTimes(1));
      await view.update({ current: target({ ready: true }), onAccessLost });
      expect(screen.getByText(ERASURE_IMPACT_STRINGS.forbidden)).toBeOnTheScreen();
      expect(api.requests).toHaveLength(1);
    });
  });

  describe('a refusal after counts were shown', () => {
    it('hides and removes the counts at once, latches the visit, and only a fresh scope reads again', async () => {
      let refuse = false;
      const api = createFakeApi(() =>
        refuse ? errorResponse(403, 'forbidden') : jsonResponse(withOrders(2))
      );
      const onAccessLost = jest.fn();
      const view = await mount({ api, onAccessLost });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      refuse = true;
      await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
      await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
      expect(ordersCount()).toBeNull();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.refresh)).toBeNull();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.retry)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));

      // The same props again, even with the server now willing, stay refused and read nothing.
      refuse = false;
      await view.update({ onAccessLost });
      await view.update({ onAccessLost: jest.fn() });
      expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen();
      expect(ordersCount()).toBeNull();
      expect(api.requests).toHaveLength(2);
      expect(onAccessLost).toHaveBeenCalledTimes(1);

      // A verified fresh scope, a new session, replaces the visit and reads for itself.
      await view.update({ current: target({ sessionId: 'session-b' }), onAccessLost });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      expect(api.requests).toHaveLength(3);
    });

    it.each([401, 404])(
      'a %s on refresh has the same effect: no counts, no callback twice, no retry',
      async (status) => {
        let refuse = false;
        const api = createFakeApi(() =>
          refuse ? errorResponse(status, 'refused') : jsonResponse(withOrders(2))
        );
        const onAccessLost = jest.fn();
        const view = await mount({ api, onAccessLost });
        await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
        refuse = true;
        await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
        await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
        expect(ordersCount()).toBeNull();
        expect(onAccessLost).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
      }
    );
  });

  describe('retired visits', () => {
    it('a stale Refresh handler dispatches nothing after the session, client or visit changed', async () => {
      const first = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api: first });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const stale = mockRefreshHandlers[mockRefreshHandlers.length - 1]!;
      const secondApi = createFakeApi(NEVER);
      await view.update({ api: secondApi });
      const dispatched = secondApi.requests.length;
      stale();
      stale();
      expect(first.requests).toHaveLength(1);
      expect(secondApi.requests).toHaveLength(dispatched);
    });

    it('a Refresh handler from before readiness was lost does nothing once it returns', async () => {
      const api = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const stale = mockRefreshHandlers[mockRefreshHandlers.length - 1]!;
      await view.update({ current: target({ ready: false }) });
      stale();
      await view.update({ current: target({ ready: true }) });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const before = api.requests.length;
      stale();
      expect(api.requests).toHaveLength(before);
    });

    it('a Refresh handler pressed after unmount or refusal dispatches nothing', async () => {
      let refuse = false;
      const api = createFakeApi(() =>
        refuse ? errorResponse(403, 'forbidden') : jsonResponse(withOrders(2))
      );
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const beforeRefusal = mockRefreshHandlers[mockRefreshHandlers.length - 1]!;
      refuse = true;
      await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
      await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
      expect(api.requests).toHaveLength(2);
      beforeRefusal();
      expect(api.requests).toHaveLength(2);
      await view.unmount();
      beforeRefusal();
      expect(api.requests).toHaveLength(2);
    });

    it('an answer that arrives after the scope changed is never accepted, cached or shown', async () => {
      const late = deferred<Response>();
      const first = createFakeApi(() => late.promise);
      const view = await mount({ api: first });
      const secondApi = createFakeApi(() => jsonResponse(withOrders(2)));
      await view.update({ api: secondApi, current: target({ sessionId: 'session-b' }) });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      late.resolve(jsonResponse(withOrders(9)));
      await waitFor(() => expect(first.requests).toHaveLength(1));
      expect(ordersCount()).toHaveTextContent('2');
      expect(cachedReviews(view.queryClient)).toBe(1);
    });

    it('a refusal that arrives after retirement neither latches the new visit nor calls the host', async () => {
      const late = deferred<Response>();
      const first = createFakeApi(() => late.promise);
      const onAccessLost = jest.fn();
      const view = await mount({ api: first, onAccessLost });
      const secondApi = createFakeApi(() => jsonResponse(withOrders(2)));
      await view.update({
        api: secondApi,
        current: target({ sessionId: 'session-b' }),
        onAccessLost,
      });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      late.resolve(errorResponse(403, 'forbidden'));
      await waitFor(() => expect(first.requests).toHaveLength(1));
      expect(onAccessLost).not.toHaveBeenCalled();
      expect(ordersCount()).toHaveTextContent('2');
      expect(screen.queryByTestId('erasure-impact-error')).toBeNull();
    });

    it('a late answer after unmount neither calls the host nor leaves a cached answer', async () => {
      const late = deferred<Response>();
      const api = createFakeApi(() => late.promise);
      const onAccessLost = jest.fn();
      const view = await mount({ api, onAccessLost });
      await view.unmount();
      late.resolve(errorResponse(401, 'unauthorized'));
      await waitFor(() => expect(api.requests).toHaveLength(1));
      expect(onAccessLost).not.toHaveBeenCalled();
      expect(cachedReviews(view.queryClient)).toBe(0);
    });
  });

  describe('session coherence', () => {
    it('a session that stops belonging to the user hides the counts, wipes the cache and reads nothing more', async () => {
      const api = createFakeApi(() => jsonResponse(withOrders(2)));
      const view = await mount({ api });
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      await view.update({ current: target({ sessionUserId: SECOND_USER_ID }) });
      expect(ordersCount()).toBeNull();
      expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
      expect(api.requests).toHaveLength(1);
      await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
    });
  });

  describe('a host-owned visit', () => {
    /** A host screen that owns the private read visit, as the inventory and orders screens do. */
    function HostedReview({
      api,
      queryClient,
      current,
      onHostDenied,
      onAccessLost,
    }: HarnessProps & { onHostDenied: () => void }) {
      const visit = usePrivateReadVisit(onHostDenied);
      return (
        <QueryClientProvider client={queryClient}>
          <ApiClientProvider client={api.client}>
            <Text testID="host-state">{visit.refused ? 'host-refused' : 'host-open'}</Text>
            <Pressable testID="host-refuse" onPress={visit.refuse} />
            <CustomerErasureImpactReview
              authorizationVisit={visit}
              onAccessLost={onAccessLost}
              target={current}
            />
          </ApiClientProvider>
        </QueryClientProvider>
      );
    }

    it('a refusal in the review refuses the host’s visit once, and the host callback runs once', async () => {
      let refuse = false;
      const api = createFakeApi(() =>
        refuse ? errorResponse(403, 'forbidden') : jsonResponse(withOrders(2))
      );
      const onHostDenied = jest.fn();
      const onAccessLost = jest.fn();
      const queryClient = createTestQueryClient();
      await render(
        <HostedReview
          api={api}
          current={target()}
          onAccessLost={onAccessLost}
          onHostDenied={onHostDenied}
          queryClient={queryClient}
        />
      );
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      refuse = true;
      await fireEvent.press(screen.getByText(ERASURE_IMPACT_STRINGS.refresh));
      await waitFor(() =>
        expect(screen.getByTestId('host-state')).toHaveTextContent('host-refused')
      );
      expect(ordersCount()).toBeNull();
      expect(screen.getByText(ERASURE_IMPACT_STRINGS.forbidden)).toBeOnTheScreen();
      expect(onHostDenied).toHaveBeenCalledTimes(1);
      expect(onAccessLost).toHaveBeenCalledTimes(1);
      expect(api.requests).toHaveLength(2);
      await waitFor(() => expect(cachedReviews(queryClient)).toBe(0));
    });

    it('a refusal the host already took hides the counts at once and dispatches nothing more', async () => {
      const api = createFakeApi(() => jsonResponse(withOrders(2)));
      const onHostDenied = jest.fn();
      const onAccessLost = jest.fn();
      const queryClient = createTestQueryClient();
      await render(
        <HostedReview
          api={api}
          current={target()}
          onAccessLost={onAccessLost}
          onHostDenied={onHostDenied}
          queryClient={queryClient}
        />
      );
      await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
      const stale = mockRefreshHandlers[mockRefreshHandlers.length - 1]!;
      await fireEvent.press(screen.getByTestId('host-refuse'));
      expect(onHostDenied).toHaveBeenCalledTimes(1);
      expect(ordersCount()).toBeNull();
      expect(screen.queryByText(ERASURE_IMPACT_STRINGS.refresh)).toBeNull();
      expect(screen.getByText(ERASURE_IMPACT_STRINGS.forbidden)).toBeOnTheScreen();
      stale();
      expect(api.requests).toHaveLength(1);
      expect(onAccessLost).not.toHaveBeenCalled();
      await waitFor(() => expect(cachedReviews(queryClient)).toBe(0));
    });
  });
});

describe('staged exact erasure reader proof', () => {
  it('uses the expected member POST and hides/removes on authority retirement before any rerender', async () => {
    let live = true;
    const listeners = new Set<() => void>();
    const actorProof = {
      memberId: '11111111-1111-4111-8111-111111111111',
      epoch: 1,
      isCurrent: () => live,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
    const api = createFakeApi(() => jsonResponse(preview()));
    const view = await mount({ api, current: target({ actorProof }) });
    await waitFor(() => expect(screen.getByTestId('erasure-impact-review')).toBeOnTheScreen());
    expect(api.requests).toEqual([
      expect.objectContaining({ method: 'POST', path: `${PATH}/actor-bound` }),
    ]);
    const stale = mockRefreshHandlers.at(-1)!;
    await act(async () => {
      live = false;
      listeners.forEach((listener) => listener());
      stale();
    });
    expect(screen.queryByTestId('erasure-impact-review')).toBeNull();
    await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
    expect(api.requests).toHaveLength(1);
  });
});

describe('known connection retirement', () => {
  const wasOnline = onlineManager.isOnline();
  beforeEach(() => onlineManager.setOnline(true));
  afterEach(() => onlineManager.setOnline(wasOnline));

  it('does not read while known offline and starts one fresh check after reconnecting', async () => {
    onlineManager.setOnline(false);
    const api = createFakeApi(() => jsonResponse(withOrders(2)));
    const view = await mount({ api });
    expect(screen.getByTestId('erasure-impact-offline')).toBeOnTheScreen();
    expect(api.requests).toHaveLength(0);
    expect(cachedReviews(view.queryClient)).toBe(0);
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
    expect(api.requests).toHaveLength(1);
  });

  it('hides counts and retires a retained refresh even when offline and online occur in one act', async () => {
    const fresh = deferred<Response>();
    let reads = 0;
    const api = createFakeApi(() => (++reads === 1 ? jsonResponse(withOrders(2)) : fresh.promise));
    const view = await mount({ api });
    await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
    const retained = mockRefreshHandlers.at(-1)!;
    await act(async () => {
      onlineManager.setOnline(false);
      retained();
      onlineManager.setOnline(true);
      retained();
    });
    await waitFor(() => expect(api.requests).toHaveLength(2));
    expect(ordersCount()).toBeNull();
    expect(cachedReviews(view.queryClient)).toBe(0);
    await act(async () => retained());
    expect(api.requests).toHaveLength(2);
    fresh.resolve(jsonResponse(withOrders(4)));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('4'));
    await act(async () => retained());
    expect(api.requests).toHaveLength(2);
  });

  it('never commits the old exact-actor count during a transition-batched online ABA', async () => {
    const fresh = deferred<Response>();
    let reads = 0;
    const actorProof = {
      memberId: '11111111-1111-4111-8111-111111111111',
      epoch: 1,
      isCurrent: () => true,
      subscribe: () => () => undefined,
    };
    const api = createFakeApi(() => (++reads === 1 ? jsonResponse(withOrders(2)) : fresh.promise));
    const view = await mount({ api, current: target({ actorProof }) });
    await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
    const retained = mockRefreshHandlers.at(-1)!;
    mockCommittedOrderCounts.length = 0;
    await act(async () => {
      startTransition(() => {
        onlineManager.setOnline(false);
        retained();
        onlineManager.setOnline(true);
        retained();
      });
    });
    await waitFor(() => expect(api.requests).toHaveLength(2));
    expect(ordersCount()).toBeNull();
    expect(cachedReviews(view.queryClient)).toBe(0);
    expect(mockCommittedOrderCounts).not.toContain('2');
    expect(api.requests).toEqual([
      expect.objectContaining({ method: 'POST', path: `${PATH}/actor-bound` }),
      expect.objectContaining({ method: 'POST', path: `${PATH}/actor-bound` }),
    ]);
    await act(async () => fresh.resolve(jsonResponse(withOrders(4))));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('4'));
    expect(mockCommittedOrderCounts).toContain('4');
    expect(mockCommittedOrderCounts).not.toContain('2');
  });

  it('hides earlier counts during a refresh, and a late success from before reconnect cannot reappear', async () => {
    const late = deferred<Response>();
    const fresh = deferred<Response>();
    let reads = 0;
    const api = createFakeApi(() => {
      reads += 1;
      if (reads === 1) return jsonResponse(withOrders(2));
      return reads === 2 ? late.promise : fresh.promise;
    });
    const view = await mount({ api });
    await waitFor(() => expect(ordersCount()).toHaveTextContent('2'));
    const retained = mockRefreshHandlers.at(-1)!;
    mockCommittedOrderCounts.length = 0;
    await act(async () => {
      retained();
      retained();
    });
    await waitFor(() => expect(api.requests).toHaveLength(2));
    // The new request must never dispatch while the prior answer is still displayed or cached.
    expect(ordersCount()).toBeNull();
    expect(screen.getByTestId('erasure-impact-loading')).toBeOnTheScreen();
    expect(cachedReviews(view.queryClient)).toBe(0);
    expect(mockCommittedOrderCounts).not.toContain('2');
    await act(async () => onlineManager.setOnline(false));
    expect(screen.getByTestId('erasure-impact-offline')).toBeOnTheScreen();
    expect(cachedReviews(view.queryClient)).toBe(0);
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(api.requests).toHaveLength(3));
    await act(async () => fresh.resolve(jsonResponse(withOrders(4))));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('4'));
    await act(async () => late.resolve(jsonResponse(withOrders(99))));
    expect(ordersCount()).toHaveTextContent('4');
    expect(api.requests).toHaveLength(3);
  });

  it('latches a genuine late refusal from before reconnect instead of exposing fresh counts', async () => {
    const late = deferred<Response>();
    let reads = 0;
    const api = createFakeApi(() => (++reads === 1 ? late.promise : jsonResponse(withOrders(4))));
    const onAccessLost = jest.fn();
    const view = await mount({ api, onAccessLost });
    await waitFor(() => expect(api.requests).toHaveLength(1));
    await act(async () => onlineManager.setOnline(false));
    expect(screen.getByTestId('erasure-impact-offline')).toBeOnTheScreen();
    await act(async () => onlineManager.setOnline(true));
    await waitFor(() => expect(ordersCount()).toHaveTextContent('4'));
    await act(async () => late.resolve(errorResponse(403, 'forbidden')));
    await waitFor(() => expect(screen.getByTestId('erasure-impact-error')).toBeOnTheScreen());
    expect(ordersCount()).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(ERASURE_IMPACT_STRINGS.retry)).toBeNull();
    await waitFor(() => expect(cachedReviews(view.queryClient)).toBe(0));
    expect(api.requests).toHaveLength(2);
  });
});
