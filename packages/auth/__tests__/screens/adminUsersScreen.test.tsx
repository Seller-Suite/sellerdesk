import { createApiClient, useApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { useWindowDimensions } from 'react-native';

import { AdminUsersScreen } from '../../src/screens/adminUsersScreen';
import type { AdminReadScope } from '../../src/types';

jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  useApiClient: jest.fn(),
}));
const mockPressHandlers: { label: string; onPress: () => void }[] = [];
jest.mock('@repo/ui', () => {
  const actual = jest.requireActual('@repo/ui');
  const { createElement } = jest.requireActual('react');
  return {
    ...actual,
    /** Records every press handler a render supplied, so a test can call an old one. */
    Button: (props: { label: string; onPress: () => void }) => {
      mockPressHandlers.push({ label: props.label, onPress: props.onPress });
      return createElement(actual.Button, props);
    },
  };
});
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 1280, height: 800, scale: 1, fontScale: 1 })),
}));

const scope: AdminReadScope = { adminId: 'admin-1', sessionId: 'session-1', clientRevision: 0 };
const asha = {
  id: '1',
  name: 'Asha',
  email: 'asha@example.test',
  role: 'admin',
  emailVerified: true,
};
const dev = { id: '2', name: 'Dev', email: 'dev@example.test', role: 'user', emailVerified: false };
const forbidden = () =>
  Response.json({ error: { code: 'forbidden', message: 'Forbidden' } }, { status: 403 });

/** Builds a page response in the shape the admin route returns. */
function usersPage(users: unknown[], hasNextPage = false) {
  return Response.json({ users, hasNextPage });
}

/** Points the app client at a controlled transport and returns an isolated query client. */
function arrange(fetcher: jest.Mock) {
  jest
    .mocked(useApiClient)
    .mockReturnValue(createApiClient('https://api.example.test', { fetch: fetcher }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  /** Wraps the screen in the isolated query client. */
  const wrap = (element: ReactElement) => (
    <QueryClientProvider client={queryClient}>{element}</QueryClientProvider>
  );
  return { queryClient, wrap };
}

/** Reads the page number each request asked for. */
function requestedPages(fetcher: jest.Mock) {
  return fetcher.mock.calls.map((call) => new URL(String(call[0])).searchParams.get('page'));
}

describe('AdminUsersScreen', () => {
  it('shows an authorized read, paginates, and shows account status and empty pages', async () => {
    const fetcher = jest.fn(async (url: string) =>
      new URL(url).searchParams.get('page') === '1' ? usersPage([asha, dev], true) : usersPage([])
    );
    const { wrap } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready scope={scope} />));

    expect(await screen.findByText('Email unverified')).toBeOnTheScreen();
    expect(screen.getByText('Admin')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('No users on this page.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Asha')).toBeOnTheScreen();
    expect(requestedPages(fetcher)).toEqual(['1', '2', '1']);
  });

  it('reads nothing and shows the refusal when there is no authorized scope', async () => {
    const fetcher = jest.fn();
    const { wrap } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready scope={null} />));

    expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('shows loading, then a retryable error that reads again only once per press', async () => {
    const fetcher = jest
      .fn()
      .mockImplementation(async () =>
        Response.json({ error: { code: 'unavailable', message: 'x' } }, { status: 500 })
      );
    const { wrap } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready scope={scope} />));
    expect(screen.getByText('Loading users…')).toBeOnTheScreen();

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Could not load users.')
    );
    const callsBefore = fetcher.mock.calls.length;
    fetcher.mockImplementation(async () => usersPage([asha]));
    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Asha')).toBeOnTheScreen();
    expect(fetcher.mock.calls.length).toBe(callsBefore + 1);
  });

  it('refuses a first read the server forbids: no data, no retry, one access-lost notice', async () => {
    const fetcher = jest.fn(async () => forbidden());
    const onAccessLost = jest.fn();
    const { wrap, queryClient } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready onAccessLost={onAccessLost} scope={scope} />));

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.')
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['admin'] })).toHaveLength(0);
  });

  it('drops shown users and cached pages when access is revoked mid-visit', async () => {
    const fetcher = jest.fn(async (url: string) =>
      new URL(url).searchParams.get('page') === '1' ? usersPage([asha], true) : forbidden()
    );
    const onAccessLost = jest.fn();
    const { wrap, queryClient } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready onAccessLost={onAccessLost} scope={scope} />));
    await screen.findByText('Asha');

    await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.')
    );

    expect(screen.queryByText('Asha')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(onAccessLost).toHaveBeenCalledTimes(1);
    expect(queryClient.getQueryCache().findAll({ queryKey: ['admin'] })).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('retires the previous session so its late data never shows after a session swap', async () => {
    const releases: Record<string, (response: Response) => void> = {};
    const fetcher = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          releases[String(fetcher.mock.calls.length)] = resolve;
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const { wrap, queryClient } = arrange(fetcher as unknown as jest.Mock);
    const view = await render(wrap(<AdminUsersScreen ready scope={scope} />));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const firstRelease = releases['1'];

    await view.rerender(
      wrap(
        <AdminUsersScreen ready scope={{ ...scope, adminId: 'admin-2', sessionId: 'session-2' }} />
      )
    );
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await act(async () => firstRelease?.(usersPage([asha])));
    expect(screen.queryByText('Asha')).toBeNull();

    await act(async () => releases['2']?.(usersPage([dev])));
    expect(await screen.findByText('Dev')).toBeOnTheScreen();
    expect(screen.queryByText('Asha')).toBeNull();
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.queryKey[2]);
    expect(keys).not.toContain('admin-1');
  });

  it('ignores a pagination callback retained from an earlier render', async () => {
    const fetcher = jest.fn(async (url: string) =>
      usersPage([asha], new URL(url).searchParams.get('page') !== '3')
    );
    const { wrap } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready scope={scope} />));
    await screen.findByRole('button', { name: 'Next page' });
    const retained = mockPressHandlers.find((handler) => handler.label === 'Next page')?.onPress;

    await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
    await screen.findByRole('button', { name: 'Previous page' });
    await act(async () => retained?.());

    expect(requestedPages(fetcher)).toEqual(['1', '2']);
  });

  it('keeps the same content for narrow and wide layouts', async () => {
    const fetcher = jest.fn(async () => usersPage([asha]));
    const { wrap } = arrange(fetcher);
    for (const width of [320, 1280]) {
      jest
        .mocked(useWindowDimensions)
        .mockReturnValue({ width, height: 800, scale: 1, fontScale: 1 });
      const view = await render(wrap(<AdminUsersScreen ready scope={scope} />));
      expect(await screen.findByText('Asha')).toBeOnTheScreen();
      await view.unmount();
    }
  });

  it('shows nothing private and reads nothing while the session is not settled', async () => {
    const fetcher = jest.fn(async () => usersPage([asha]));
    const { wrap } = arrange(fetcher);
    await render(wrap(<AdminUsersScreen ready={false} scope={scope} />));

    expect(screen.getByText('Loading users…')).toBeOnTheScreen();
    expect(screen.queryByText('Asha')).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('drops shown users while the session revalidates and reads fresh once it settles', async () => {
    const fetcher = jest.fn(async () => usersPage([asha], true));
    const { wrap, queryClient } = arrange(fetcher);
    const view = await render(wrap(<AdminUsersScreen ready scope={scope} />));
    await screen.findByText('Asha');
    await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));

    await view.rerender(wrap(<AdminUsersScreen ready={false} scope={scope} />));
    expect(screen.queryByText('Asha')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull();
    expect(queryClient.getQueryCache().findAll({ queryKey: ['admin'] })).toHaveLength(0);

    await view.rerender(wrap(<AdminUsersScreen ready scope={scope} />));
    expect(await screen.findByText('Asha')).toBeOnTheScreen();
    expect(requestedPages(fetcher)).toEqual(['1', '2', '2']);
  });

  it('discards a read that is still in flight when the session stops being settled', async () => {
    let release: (response: Response) => void = () => undefined;
    const fetcher = jest.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          release = resolve;
          init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        })
    );
    const { wrap } = arrange(fetcher as unknown as jest.Mock);
    const view = await render(wrap(<AdminUsersScreen ready scope={scope} />));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));

    await view.rerender(wrap(<AdminUsersScreen ready={false} scope={scope} />));
    await act(async () => release(usersPage([asha])));

    expect(screen.queryByText('Asha')).toBeNull();
  });

  it('ignores a retained press while the session is not settled', async () => {
    const fetcher = jest.fn(async () => usersPage([asha], true));
    const { wrap } = arrange(fetcher);
    const view = await render(wrap(<AdminUsersScreen ready scope={scope} />));
    await screen.findByRole('button', { name: 'Next page' });
    const retained = mockPressHandlers.find((handler) => handler.label === 'Next page')?.onPress;

    await view.rerender(wrap(<AdminUsersScreen ready={false} scope={scope} />));
    await act(async () => retained?.());

    expect(requestedPages(fetcher)).toEqual(['1']);
  });
});
