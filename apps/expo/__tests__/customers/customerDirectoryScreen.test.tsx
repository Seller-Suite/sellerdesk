import { ApiError } from '@repo/api-client';
import { ThemeModeProvider } from '@repo/ui';
import { notifyManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { useEffect, useState, type PropsWithChildren } from 'react';
import * as ReactNative from 'react-native';

import { CustomerDirectoryScreen } from '@/customers/customerDirectoryScreen';
import type { CustomerDirectoryReader, CustomerDirectoryScope } from '@/customers/types';
import { customerScopeKey } from '@/customers/utils';

import {
  TEST_CUSTOMER_ID,
  TEST_DETAIL,
  TEST_LIST_PAGE,
  TEST_OTHER_CUSTOMER_ID,
  TEST_SCOPE,
} from '../utils/customerFixtures';

// Deliver query notifications synchronously so no timer-driven update lands between tests outside act.
notifyManager.setScheduler((callback) => callback());

const listCustomers = jest.fn();
const getCustomer = jest.fn();
const reader: CustomerDirectoryReader = { listCustomers, getCustomer };
const FIRST_ROW = { name: 'View TEST-ONLY Asha Buyer' };
const REFUSAL = 'You do not have access to customers in this workspace.';
let client: QueryClient;

/** Real React Query with in-memory defaults and a synthetic reader. */
function Wrapper({ children }: PropsWithChildren) {
  const [queryClient] = useState(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return client;
  });
  useEffect(() => () => queryClient.clear(), [queryClient]);
  return (
    <ThemeModeProvider storage={{ read: () => 'light', write: jest.fn() }}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </ThemeModeProvider>
  );
}

/** Renders the screen for the standard synthetic scope. */
async function renderDirectory(onAccessLost?: () => void) {
  return render(
    <CustomerDirectoryScreen
      scope={TEST_SCOPE}
      ready
      reader={reader}
      onAccessLost={onAccessLost}
    />,
    { wrapper: Wrapper }
  );
}

/** Types a term and submits with the Search button. */
async function searchFor(term: string) {
  await fireEvent.changeText(screen.getByLabelText('Search customers'), term);
  await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  listCustomers.mockResolvedValue(TEST_LIST_PAGE);
  getCustomer.mockResolvedValue(TEST_DETAIL);
});

describe('fail closed', () => {
  it('reads nothing without a session or workspace', async () => {
    await render(<CustomerDirectoryScreen scope={null} ready reader={reader} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText('Sign in and select a workspace to view customers.')).toBeTruthy();
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('reads nothing without the visibility permission', async () => {
    await render(
      <CustomerDirectoryScreen
        scope={{ ...TEST_SCOPE, permissions: ['orders.read'] }}
        ready
        reader={reader}
      />,
      { wrapper: Wrapper }
    );
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('shows a refusal with no retry, no stale data and no leaked detail when the list is refused', async () => {
    const onAccessLost = jest.fn();
    listCustomers.mockRejectedValue(new ApiError(403, 'forbidden', 'TEST-ONLY leaked detail'));
    await renderDirectory(onAccessLost);
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.queryByText(/leaked detail/)).toBeNull();
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });
});

describe('list and search', () => {
  it('loads the list on open, showing only the phone tail and no outstanding balance', async () => {
    await renderDirectory();
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    expect(listCustomers).toHaveBeenCalledWith(
      TEST_SCOPE.workspaceId,
      {},
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(screen.getByText('Phone ending 0001')).toBeTruthy();
    expect(screen.queryByText(/outstanding|balance/i)).toBeNull();
  });

  it('sends a search only on an explicit submit', async () => {
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockClear();
    await fireEvent.changeText(screen.getByLabelText('Search customers'), 'Asha');
    expect(listCustomers).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(listCustomers).toHaveBeenCalledTimes(1));
    expect(listCustomers).toHaveBeenCalledWith(
      TEST_SCOPE.workspaceId,
      { search: 'Asha' },
      expect.objectContaining({ signal: expect.anything() })
    );
  });

  it('submits from the keyboard search action', async () => {
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockClear();
    await fireEvent.changeText(screen.getByLabelText('Search customers'), ' Ravi ');
    await fireEvent(screen.getByLabelText('Search customers'), 'submitEditing');
    await waitFor(() => expect(listCustomers).toHaveBeenCalledTimes(1));
    expect(listCustomers.mock.calls[0][1]).toEqual({ search: 'Ravi' });
  });

  it('rejects an invalid term locally without a request', async () => {
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockClear();
    await searchFor('ab');
    expect(screen.getByText(/characters, without control characters/)).toBeTruthy();
    expect(listCustomers).not.toHaveBeenCalled();
  });

  it('shows empty, no-results and loading states', async () => {
    listCustomers.mockResolvedValueOnce({ items: [], nextCursor: null });
    await renderDirectory();
    expect(await screen.findByText('No customers yet')).toBeTruthy();

    listCustomers.mockResolvedValueOnce({ items: [], nextCursor: null });
    await searchFor('Nobody');
    expect(await screen.findByText('No matching customers')).toBeTruthy();

    listCustomers.mockReturnValueOnce(new Promise(() => undefined));
    await searchFor('Pending');
    expect(await screen.findByText('Loading customers…')).toBeTruthy();
  });

  it('retries a transient failure and returns to the full list on Clear search', async () => {
    listCustomers.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await renderDirectory();
    expect(await screen.findByText('Could not load customers.')).toBeTruthy();
    expect(screen.queryByText(/TEST-ONLY detail/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();

    listCustomers.mockResolvedValueOnce({ items: [], nextCursor: null });
    await searchFor('Nobody');
    await screen.findByText('No matching customers');
    await fireEvent.press(screen.getByRole('button', { name: 'Clear search' }));
    expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
    expect(listCustomers.mock.calls.at(-1)?.[1]).toEqual({});
  });

  it('fails closed on a malformed or over-sharing response', async () => {
    listCustomers.mockResolvedValueOnce({
      items: [{ ...TEST_LIST_PAGE.items[0], phoneLast4: '+910000000001' }],
      nextCursor: null,
    });
    await renderDirectory();
    expect(await screen.findByText('Could not load customers.')).toBeTruthy();
    expect(screen.queryByText(/0000000001/)).toBeNull();
  });

  it('pages with the server cursor, keeps order, and never repeats a customer', async () => {
    listCustomers.mockResolvedValueOnce({ ...TEST_LIST_PAGE, nextCursor: 'next_-1' });
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockResolvedValueOnce({
      items: [
        TEST_LIST_PAGE.items[1],
        {
          customerId: '00000000-0000-4000-8000-000000000003',
          displayName: 'TEST-ONLY Zoya',
          phoneLast4: null,
        },
      ],
      nextCursor: null,
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByRole('button', { name: 'View TEST-ONLY Zoya' })).toBeTruthy();
    expect(listCustomers.mock.calls.at(-1)?.[1]).toEqual({ cursor: 'next_-1' });
    expect(screen.getAllByRole('button', { name: 'View TEST-ONLY Ravi Buyer' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Load more customers' })).toBeNull();
  });

  it('keeps loaded rows and offers a retry when a later page fails transiently', async () => {
    listCustomers.mockResolvedValueOnce({ ...TEST_LIST_PAGE, nextCursor: 'next_-1' });
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByText('Could not load customers.')).toBeTruthy();
    expect(screen.getByRole('button', FIRST_ROW)).toBeTruthy();
    listCustomers.mockResolvedValueOnce({ items: [], nextCursor: null });
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.queryByText('Could not load customers.')).toBeNull());
  });
});

describe('late refusal in the same visit', () => {
  it('replaces the loaded list when a later page is refused', async () => {
    const onAccessLost = jest.fn();
    listCustomers.mockResolvedValueOnce({ ...TEST_LIST_PAGE, nextCursor: 'next_-1' });
    await renderDirectory(onAccessLost);
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await fireEvent.press(screen.getByRole('button', { name: 'Load more customers' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('replaces the whole directory, list included, when a profile is refused', async () => {
    const onAccessLost = jest.fn();
    getCustomer.mockRejectedValueOnce(new ApiError(403, 'forbidden', 'TEST-ONLY'));
    await renderDirectory(onAccessLost);
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', { name: 'View TEST-ONLY Ravi Buyer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Back to customers' })).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('treats a 401 on search like a refusal', async () => {
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    listCustomers.mockRejectedValueOnce(new ApiError(401, 'unauthorized', 'TEST-ONLY'));
    await searchFor('Asha');
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
  });
});

describe('detail', () => {
  /** Opens the first customer from the list. */
  async function openFirstCustomer() {
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
  }

  it('shows the profile, recent orders and a way back on a narrow screen', async () => {
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' })).toBeTruthy();
    expect(getCustomer).toHaveBeenCalledWith(
      TEST_SCOPE.workspaceId,
      TEST_CUSTOMER_ID,
      expect.objectContaining({ signal: expect.anything() })
    );
    expect(screen.getByLabelText('Channels: Whatsapp')).toBeTruthy();
    expect(screen.getByLabelText('Total orders: 2')).toBeTruthy();
    expect(screen.getByLabelText(/^Total spent: .*2,500\.50/)).toBeTruthy();
    expect(screen.getByLabelText('Tags: TEST-VIP')).toBeTruthy();
    expect(screen.getByLabelText(/^Order ORD-001001, New/)).toBeTruthy();
    expect(screen.queryByLabelText('Search customers')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    expect(await screen.findByLabelText('Search customers')).toBeTruthy();
  });

  it('shows not-provided states for missing optional data', async () => {
    getCustomer.mockResolvedValueOnce({
      ...TEST_DETAIL,
      phoneLast4: null,
      channels: [],
      tags: [],
      orders: { ...TEST_DETAIL.orders, totalOrders: 0, totalSpentMinor: 0, recent: [] },
    });
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByLabelText('Phone: Not provided')).toBeTruthy();
    expect(screen.getByLabelText('Channels: Not provided')).toBeTruthy();
    expect(screen.getByLabelText('Tags: Not provided')).toBeTruthy();
    expect(screen.getByText('No orders yet.')).toBeTruthy();
  });

  it('explains when the role cannot see order history', async () => {
    getCustomer.mockResolvedValueOnce({ ...TEST_DETAIL, orders: null });
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByText('Order history is not available for your role.')).toBeTruthy();
    expect(screen.queryByLabelText(/^Total orders/)).toBeNull();
  });

  it('shows a loading state and then a retryable failure', async () => {
    getCustomer.mockReturnValueOnce(new Promise(() => undefined));
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByText('Loading customer…')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));

    getCustomer.mockRejectedValueOnce(new Error('TEST-ONLY detail'));
    await fireEvent.press(await screen.findByRole('button', { name: 'View TEST-ONLY Ravi Buyer' }));
    expect(await screen.findByText('Could not load this customer.')).toBeTruthy();
    expect(screen.queryByText(/TEST-ONLY detail/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(getCustomer).toHaveBeenCalledTimes(3));
  });

  it('treats a 404 profile as a refusal, because the route also answers 404 for an unreadable workspace', async () => {
    const onAccessLost = jest.fn();
    getCustomer.mockRejectedValueOnce(new ApiError(404, 'not_found', 'TEST-ONLY'));
    await renderDirectory(onAccessLost);
    await openFirstCustomer();
    expect(await screen.findByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
  });

  it('shows the error state instead of crashing on a malformed or over-sharing detail', async () => {
    getCustomer.mockResolvedValueOnce({ ...TEST_DETAIL, tags: undefined });
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByText('Could not load this customer.')).toBeTruthy();
  });

  it('rejects extra server fields rather than caching them', async () => {
    getCustomer.mockResolvedValueOnce({ ...TEST_DETAIL, email: 'TEST-ONLY@example.invalid' });
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByText('Could not load this customer.')).toBeTruthy();
    const cached = client
      .getQueryCache()
      .findAll({ queryKey: ['customer-directory'] })
      .map((query) => query.state.data);
    expect(JSON.stringify(cached)).not.toContain('TEST-ONLY@example.invalid');
  });

  it('rejects a detail response for a different customer', async () => {
    getCustomer.mockResolvedValueOnce({ ...TEST_DETAIL, customerId: TEST_OTHER_CUSTOMER_ID });
    await renderDirectory();
    await openFirstCustomer();
    expect(await screen.findByText('Could not load this customer.')).toBeTruthy();
    expect(screen.queryByText('TEST-ONLY Asha Buyer', { exact: true })).toBeNull();
  });
});

describe('privacy and isolation', () => {
  it('keeps no detail data after leaving the profile', async () => {
    const detailKey = [...customerScopeKey(TEST_SCOPE), 'detail'];
    await renderDirectory();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });

    // Before leaving, the exact visit's detail query holds the profile, so the prefix really matches it.
    const cached = client.getQueryCache().findAll({ queryKey: detailKey });
    expect(cached).toHaveLength(1);
    expect(cached[0]!.queryKey).toEqual([...detailKey, TEST_CUSTOMER_ID]);
    expect(cached[0]!.state.data).toEqual(TEST_DETAIL);

    await fireEvent.press(screen.getByRole('button', { name: 'Back to customers' }));
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll({ queryKey: detailKey })
          .filter((query) => query.state.data !== undefined)
      ).toHaveLength(0)
    );
    // Only the idle, data-less query for "no profile selected" may remain; the opened profile's own entry is gone.
    expect(
      client.getQueryCache().findAll({ queryKey: [...detailKey, TEST_CUSTOMER_ID] })
    ).toHaveLength(0);
    for (const query of client.getQueryCache().findAll({ queryKey: detailKey })) {
      expect(query.queryKey[query.queryKey.length - 1]).toBeNull();
      expect(query.state.data).toBeUndefined();
    }
  });

  it('keys every cached read by user, session, client, workspace, permission set and term', async () => {
    await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    await searchFor('Asha');
    await waitFor(() => expect(listCustomers).toHaveBeenCalledTimes(2));
    const keys = client
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys)
      expect(key.slice(0, 7)).toEqual([
        'customer-directory',
        'test-user',
        'test-session',
        'test-user',
        0,
        'workspace-test-1',
        'inbox.read',
      ]);
  });

  it('drops the old identity entirely when the workspace, user or permissions change', async () => {
    const { rerender } = await renderDirectory();
    const widerPermissions: CustomerDirectoryScope = {
      ...TEST_SCOPE,
      permissions: ['inbox.read', 'orders.read'],
    };

    for (const scope of [
      { ...TEST_SCOPE, workspaceId: 'workspace-test-2' },
      { ...TEST_SCOPE, userId: 'other-user' },
      { ...TEST_SCOPE, sessionId: 'other-session' },
      { ...TEST_SCOPE, sessionUserId: 'other-session-user' },
      { ...TEST_SCOPE, clientRevision: 1 },
      widerPermissions,
    ]) {
      await rerender(<CustomerDirectoryScreen scope={TEST_SCOPE} ready reader={reader} />);
      await screen.findByRole('button', FIRST_ROW);
      await fireEvent.press(screen.getByRole('button', FIRST_ROW));
      await screen.findByRole('header', { name: 'TEST-ONLY Asha Buyer' });
      let release: (page: unknown) => void = () => undefined;
      listCustomers.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
      await rerender(<CustomerDirectoryScreen scope={scope} ready reader={reader} />);
      expect(screen.queryByRole('header', { name: 'TEST-ONLY Asha Buyer' })).toBeNull();
      expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
      expect(screen.getByText('Loading customers…')).toBeTruthy();
      // Only the new identity's own read can populate the new screen.
      await act(async () => release(TEST_LIST_PAGE));
      expect(await screen.findByRole('button', FIRST_ROW)).toBeTruthy();
      expect(listCustomers.mock.calls.at(-1)?.[0]).toBe(scope.workspaceId);
    }
  });

  it('shows the refusal, not the old list, when the permission is revoked in the same visit', async () => {
    const { rerender } = await renderDirectory();
    await screen.findByRole('button', FIRST_ROW);
    await rerender(
      <CustomerDirectoryScreen scope={{ ...TEST_SCOPE, permissions: [] }} ready reader={reader} />
    );
    expect(screen.getByRole('alert')).toHaveTextContent(REFUSAL);
    expect(screen.queryByRole('button', FIRST_ROW)).toBeNull();
  });
});

describe('responsive layout', () => {
  afterEach(async () => {
    await act(async () => {
      ReactNative.Dimensions.set({ window: { width: 750, height: 1334, scale: 1, fontScale: 1 } });
    });
  });

  it('keeps the list beside the detail on a wide screen', async () => {
    ReactNative.Dimensions.set({
      window: { width: 1280, height: 800, scale: 1, fontScale: 1 },
    });
    await renderDirectory();
    await fireEvent.press(await screen.findByRole('button', FIRST_ROW));
    expect(await screen.findByLabelText('Total orders: 2')).toBeTruthy();
    expect(screen.getByLabelText('Search customers')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'View TEST-ONLY Ravi Buyer' })).toBeTruthy();
  });
});
