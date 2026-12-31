import { Text } from '@repo/ui';
import { act, render, screen, waitFor } from '@testing-library/react-native';

import { useOrderList, type OrderAccessVisit } from '@/orders/hooks';

import {
  WORKSPACE_ID,
  capabilityFor,
  createTransport,
  createWrapper,
  listedOrder,
} from '../utils/ordersRouteHarness';

/** Reports what the hook's query currently holds, so a test can see data, a stale drop or a refusal. */
function Probe({
  live,
  visit,
  isLiveOverride,
}: {
  live: { current: boolean };
  visit: OrderAccessVisit;
  isLiveOverride?: (generation: number) => boolean;
}) {
  const query = useOrderList(
    'test-scope',
    WORKSPACE_ID,
    { limit: 25 },
    true,
    visit,
    isLiveOverride ?? (() => live.current),
    1
  );
  const state = query.data
    ? `data:${query.data.pages.flatMap((page) => page.items).length}`
    : query.isError
      ? `error:${(query.error as Error).name}`
      : 'pending';
  return <Text testID="state">{state}</Text>;
}

/** An authorization visit whose refusal latch the test can inspect. */
function buildVisit() {
  return { refused: false, refuse: jest.fn(), isCurrent: () => true } as OrderAccessVisit;
}

let listing: () => Response | Promise<Response>;

/** A read the test settles later, standing in for a real in-flight network call. */
function deferListing() {
  const settle: { finish: (response: Response) => void } = { finish: () => undefined };
  listing = () =>
    new Promise<Response>((resolve) => {
      settle.finish = resolve;
    });
  return settle;
}

/** Mount the hook over the synthetic transport with a switch for its instance liveness. */
async function setup(initiallyLive: boolean, isLiveOverride?: (generation: number) => boolean) {
  const transport = createTransport({
    capability: () => capabilityFor(),
    list: () => listing(),
    create: async () => Response.json({}, { status: 500 }),
  });
  const { Wrapper } = createWrapper(transport.fetchMock);
  const live = { current: initiallyLive };
  const visit = buildVisit();
  await render(<Probe live={live} visit={visit} isLiveOverride={isLiveOverride} />, {
    wrapper: Wrapper,
  });
  return { live, visit, reads: () => transport.count('GET', '/orders') };
}

beforeEach(() => {
  listing = () => Response.json({ items: [listedOrder()], nextCursor: null });
});

it('delivers a page for a live instance (positive control)', async () => {
  const { reads } = await setup(true);
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('data:1'));
  expect(reads()).toBe(1);
});

it('dispatches no read at all for a retired instance', async () => {
  const { reads } = await setup(false);
  await waitFor(() =>
    expect(screen.getByTestId('state')).toHaveTextContent('error:StaleOrdersReadError')
  );
  expect(reads()).toBe(0);
});

it('drops a page that returns after its instance was retired instead of delivering it', async () => {
  const pending = deferListing();
  const { reads, live } = await setup(true);
  await waitFor(() => expect(reads()).toBe(1));
  live.current = false;
  await act(async () =>
    pending.finish(Response.json({ items: [listedOrder()], nextCursor: null }))
  );
  await waitFor(() =>
    expect(screen.getByTestId('state')).toHaveTextContent('error:StaleOrdersReadError')
  );
  expect(screen.getByTestId('state')).not.toHaveTextContent('data:');
});

it('still latches a real refusal that returns after the instance was retired', async () => {
  const pending = deferListing();
  const { reads, live, visit } = await setup(true);
  await waitFor(() => expect(reads()).toBe(1));
  live.current = false;
  await act(async () =>
    pending.finish(
      Response.json({ error: { code: 'forbidden', message: 'Denied' } }, { status: 403 })
    )
  );
  await waitFor(() => expect(visit.refuse).toHaveBeenCalledTimes(1));
});

it('binds a read to the generation it captured: a page returning after the generation moved on is dropped', async () => {
  const pending = deferListing();
  const generation = { current: 1 };
  const { reads } = await setup(true, (requested) => requested === generation.current);
  await waitFor(() => expect(reads()).toBe(1));
  generation.current = 2;
  await act(async () =>
    pending.finish(Response.json({ items: [listedOrder()], nextCursor: null }))
  );
  await waitFor(() =>
    expect(screen.getByTestId('state')).toHaveTextContent('error:StaleOrdersReadError')
  );
});

it('dispatches nothing for a read whose filter generation is already retired', async () => {
  const { reads } = await setup(true, () => false);
  await waitFor(() =>
    expect(screen.getByTestId('state')).toHaveTextContent('error:StaleOrdersReadError')
  );
  expect(reads()).toBe(0);
});
