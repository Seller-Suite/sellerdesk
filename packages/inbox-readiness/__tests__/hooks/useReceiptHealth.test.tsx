import type { ReceiptHealth } from '@repo/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import { useLayoutEffect } from 'react';
import { Text } from 'react-native';

import { useReadinessVisit, type ReadinessVisit } from '../../src/hooks/useReadinessVisit';
import { useReceiptHealth } from '../../src/hooks/useReceiptHealth';
import { buildReadinessScopeKey } from '../../src/utils';
import { ADMIN_SCOPE, buildHealth } from '../utils/healthFixtures';

type Capture = {
  dispatches: (() => void)[];
  refetches: (() => Promise<unknown>)[];
  visit?: ReadinessVisit;
};

// Filled by the harness after every committed render; the test resets it.
const capture: Capture = { dispatches: [], refetches: [] };

/** A component that exposes what the hook hands out on every render. */
function Harness({
  load,
  enabled = true,
}: {
  load: () => Promise<ReceiptHealth>;
  enabled?: boolean;
}) {
  const visit = useReadinessVisit();
  const { query, dispatch } = useReceiptHealth({
    scope: ADMIN_SCOPE,
    scopeKey: buildReadinessScopeKey(ADMIN_SCOPE),
    load,
    visit,
    enabled,
  });
  // Record what this render handed out, after it committed.
  useLayoutEffect(() => {
    capture.visit = visit;
    capture.dispatches.push(dispatch);
    capture.refetches.push(query.refetch);
  });
  return <Text testID="status">{`${query.status}:${visit.refused}`}</Text>;
}

describe('useReceiptHealth dispatch', () => {
  it('ignores a retry from a replaced render, and every retry once the visit was refused', async () => {
    const load = jest.fn<Promise<ReceiptHealth>, []>(async () => buildHealth());
    const client = new QueryClient();
    capture.dispatches = [];
    capture.visit = undefined;
    const tree = (
      <QueryClientProvider client={client}>
        <Harness load={load} />
      </QueryClientProvider>
    );
    const view = await render(tree);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('success:false'));
    expect(load).toHaveBeenCalledTimes(1);

    // The newest render's dispatch reads again.
    const latest = capture.dispatches[capture.dispatches.length - 1]!;
    await act(async () => latest());
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));

    // A dispatch captured before later renders was replaced, so it does nothing.
    const replaced = capture.dispatches[0]!;
    await act(async () => replaced());
    expect(load).toHaveBeenCalledTimes(2);

    // After a refusal even the newest dispatch does nothing.
    await act(async () => capture.visit!.refuse());
    await view.rerender(tree);
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent(/:true/));
    await act(async () => capture.dispatches[capture.dispatches.length - 1]!());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('sends nothing for a dispatch or a raw refetch retained from before readiness was lost', async () => {
    const load = jest.fn<Promise<ReceiptHealth>, []>(async () => buildHealth());
    const client = new QueryClient();
    capture.dispatches = [];
    capture.refetches = [];
    const tree = (enabled: boolean) => (
      <QueryClientProvider client={client}>
        <Harness load={load} enabled={enabled} />
      </QueryClientProvider>
    );
    const view = await render(tree(true));
    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('success:false'));
    const retainedDispatch = capture.dispatches.at(-1) as () => void;
    const retainedRefetch = capture.refetches.at(-1) as () => Promise<unknown>;

    await view.rerender(tree(false));
    await act(async () => {
      retainedDispatch();
      await retainedRefetch();
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(
      client
        .getQueryCache()
        .getAll()
        .filter((q) => q.state.data !== undefined)
    ).toHaveLength(0);

    await view.rerender(tree(true));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await act(async () => {
      retainedDispatch();
    });
    expect(load).toHaveBeenCalledTimes(2);
  });
});
