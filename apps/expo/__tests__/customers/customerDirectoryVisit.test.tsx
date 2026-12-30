import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';

import { CustomerDirectoryScreen } from '@/customers/customerDirectoryScreen';
import type { CustomerDirectoryReader, CustomerDirectoryScope } from '@/customers/types';

import {
  TEST_CUSTOMER_ID,
  TEST_DETAIL,
  TEST_LIST_PAGE,
  TEST_SCOPE,
} from '../utils/customerFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const mockResultsRender = jest.fn();
jest.mock('@/customers/customerResults', () => {
  const actual = jest.requireActual<typeof import('@/customers/customerResults')>(
    '@/customers/customerResults'
  );
  return {
    ...actual,
    CustomerResults: (props: Parameters<typeof actual.CustomerResults>[0]) => {
      mockResultsRender(props);
      return <actual.CustomerResults {...props} />;
    },
  };
});

const listCustomers = jest.fn();
const getCustomer = jest.fn();
const reader: CustomerDirectoryReader = { listCustomers, getCustomer };
const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const REFUSAL = 'You do not have access to customers in this workspace.';

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } })
  );
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the directory for a scope, with the readiness and authorization-refresh callback under test. */
function directory(
  scope: CustomerDirectoryScope | null,
  options: { ready?: boolean; onAccessLost?: () => void } = {}
) {
  return (
    <CustomerDirectoryScreen
      scope={scope}
      ready={options.ready ?? true}
      reader={reader}
      onAccessLost={options.onAccessLost}
    />
  );
}

/** A read the test settles later, as a slow network would. */
function deferRead() {
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((_resolve, rejectRead) => (reject = rejectRead));
  return { promise, reject };
}

/** Types a term and submits it with the Search button. */
async function searchFor(term: string) {
  await fireEvent.changeText(screen.getByLabelText('Search customers'), term);
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
}

/** The props the list last rendered with, which a native list would retain. */
function latestResults() {
  return mockResultsRender.mock.calls.at(-1)![0] as {
    onSelect: (id: string) => void;
    onLoadMore: () => void;
    onRetry: () => void;
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  listCustomers.mockResolvedValue(TEST_LIST_PAGE);
  getCustomer.mockResolvedValue(TEST_DETAIL);
});

describe('one refusal latch per visit, including retired reads', () => {
  it.each([401, 403, 404])(
    'latches when a retired search is refused with %s after another search replaced it',
    async (status) => {
      const onAccessLost = jest.fn();
      await render(directory(TEST_SCOPE, { onAccessLost }), { wrapper: Wrapper });
      await screen.findByRole('button', FIRST_ROW);
      const slow = deferRead();
      listCustomers.mockReturnValueOnce(slow.promise);
      await searchFor('Asha');
      await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
      await screen.findByRole('button', FIRST_ROW);
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    }
  );

  it.each([401, 403, 404])(
    'latches when a retired profile is refused with %s after the user went back',
    async (status) => {
      const onAccessLost = jest.fn();
      const slow = deferRead();
      getCustomer.mockReturnValueOnce(slow.promise);
      await render(directory(TEST_SCOPE, { onAccessLost }), { wrapper: Wrapper });
      await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
      await fireEvent.press(await screen.findByRole('button', { name: 'Back to customers' }));
      await screen.findByRole('button', FIRST_ROW);
      await act(async () => slow.reject(new ApiError(status, 'refused', 'TEST-ONLY')));
      expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
      expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
      expect(onAccessLost).toHaveBeenCalledTimes(1);
    }
  );

  it('does not treat a non-ApiError lookalike, a 400 or a 500 as a refusal', async () => {
    for (const failure of [
      { status: 403 },
      new ApiError(400, 'bad_request', 'TEST-ONLY'),
      new ApiError(500, 'server_error', 'TEST-ONLY'),
    ]) {
      listCustomers.mockRejectedValueOnce(failure);
      const view = await render(directory(TEST_SCOPE), { wrapper: Wrapper });
      expect(await screen.findByText('Could not load customers.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
      await view.unmount();
    }
  });

  it('keeps the latch through a readiness outage and never reads again for that visit', async () => {
    const onAccessLost = jest.fn();
    const slow = deferRead();
    listCustomers.mockReturnValueOnce(slow.promise);
    const view = await render(directory(TEST_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    expect(screen.getByText('Loading customers…')).toBeTruthy();

    await view.rerender(directory(TEST_SCOPE, { ready: false, onAccessLost }));
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByLabelText('Search customers')).toBeNull();

    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(onAccessLost).toHaveBeenCalledTimes(1);

    listCustomers.mockClear();
    await view.rerender(directory(TEST_SCOPE, { ready: true, onAccessLost }));
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(listCustomers).not.toHaveBeenCalled();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh visit, and reads again, once the identity changes after a refusal', async () => {
    listCustomers.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    const view = await render(directory(TEST_SCOPE), { wrapper: Wrapper });
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    await view.rerender(directory({ ...TEST_SCOPE, permissions: ['inbox.read', 'orders.read'] }));
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
  });

  it('ignores a retired visit whose read is refused after the workspace changed', async () => {
    const onAccessLost = jest.fn();
    const slow = deferRead();
    listCustomers.mockReturnValueOnce(slow.promise);
    const view = await render(directory(TEST_SCOPE, { onAccessLost }), { wrapper: Wrapper });
    await view.rerender(
      directory({ ...TEST_SCOPE, workspaceId: 'workspace-test-2' }, { onAccessLost })
    );
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    await act(async () => slow.reject(new ApiError(403, 'forbidden', 'TEST-ONLY')));
    expect(screen.getByRole('button', FIRST_ROW)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onAccessLost).not.toHaveBeenCalled();
  });
});

describe('retained native callbacks', () => {
  it('does nothing from a retained callback after the identity changed and came back', async () => {
    const view = await render(directory(TEST_SCOPE), { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    const retained = latestResults();

    await view.rerender(directory({ ...TEST_SCOPE, workspaceId: 'workspace-test-2' }));
    await screen.findByRole('button', FIRST_ROW);
    await view.rerender(directory(TEST_SCOPE));
    await screen.findByRole('button', FIRST_ROW);
    getCustomer.mockClear();
    listCustomers.mockClear();

    await act(async () => {
      retained.onSelect(TEST_CUSTOMER_ID);
      retained.onLoadMore();
      retained.onRetry();
    });
    expect(getCustomer).not.toHaveBeenCalled();
    expect(listCustomers).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Back to customers' })).toBeNull();
  });

  it('does nothing from a retained callback once the visit is refused', async () => {
    listCustomers.mockResolvedValueOnce({ ...TEST_LIST_PAGE, nextCursor: 'next_-1' });
    await render(directory(TEST_SCOPE), { wrapper: Wrapper });
    await screen.findByRole('button', FIRST_ROW);
    const retained = latestResults();
    listCustomers.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    listCustomers.mockClear();
    getCustomer.mockClear();

    await act(async () => {
      retained.onSelect(TEST_CUSTOMER_ID);
      retained.onLoadMore();
      retained.onRetry();
    });
    expect(getCustomer).not.toHaveBeenCalled();
    expect(listCustomers).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
  });
});

describe('readiness', () => {
  it('reads nothing while the session or workspace selection is not ready', async () => {
    await render(directory(TEST_SCOPE, { ready: false }), { wrapper: Wrapper });
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('does not claim signed out, or refuse, until ready', async () => {
    const view = await render(directory(null, { ready: false }), { wrapper: Wrapper });
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    await view.rerender(directory({ ...TEST_SCOPE, permissions: [] }, { ready: false }));
    expect(screen.getByText('Loading customers…')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
