import { Text } from '@repo/ui';
import { render, screen, waitFor } from '@testing-library/react-native';

import { useOrderList, type OrderAccessVisit } from '@/orders/hooks';

import {
  WORKSPACE_ID,
  capabilityFor,
  createTransport,
  createWrapper,
} from '../utils/ordersRouteHarness';

/** Reports what the hook's query holds: a page, a refusal's status or still pending. */
function Probe({ visit, search }: { visit: OrderAccessVisit; search?: string }) {
  const query = useOrderList(
    'actor-scope',
    WORKSPACE_ID,
    { limit: 25 },
    true,
    visit,
    () => true,
    1,
    search
  );
  const state = query.data
    ? `data:${query.data.pages.flatMap((page) => page.items).length}`
    : query.isError
      ? `error:${(query.error as { status?: number }).status ?? 'none'}`
      : 'pending';
  return <Text testID="state">{state}</Text>;
}

let listing: () => Response;

/** Mounts the hook over the synthetic transport; the listing it answers can change between tests. */
async function setup(search?: string) {
  const transport = createTransport({
    capability: () => capabilityFor(),
    list: async () => listing(),
    create: async () => Response.json({}, { status: 500 }),
  });
  const { Wrapper } = createWrapper(transport.fetchMock);
  const visit = { refused: false, refuse: jest.fn(), isCurrent: () => true } as OrderAccessVisit;
  await render(<Probe visit={visit} search={search} />, { wrapper: Wrapper });
  return { visit, reads: () => transport.count('GET', '/orders') };
}

const REFUSALS: [string, number, string][] = [
  ['a member removed or workspace suspended mid-session', 404, 'workspace_not_found'],
  ['a role that no longer grants orders.read', 403, 'forbidden'],
];

describe.each(REFUSALS)('a live read refused for %s', (_label, status, code) => {
  beforeEach(() => {
    listing = () => Response.json({ error: { code, message: 'Refused' } }, { status });
  });

  it('latches the authorization visit once and holds no stale page', async () => {
    const { visit, reads } = await setup();
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent(`error:${status}`));
    expect(visit.refuse).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('state')).not.toHaveTextContent('data:');
    expect(reads()).toBe(1);
  });
});

it('does not treat a transient server failure as a refusal', async () => {
  listing = () =>
    Response.json({ error: { code: 'internal_error', message: 'Oops' } }, { status: 500 });
  const { visit } = await setup();
  await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('error:500'));
  expect(visit.refuse).not.toHaveBeenCalled();
});
