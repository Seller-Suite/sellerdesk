import { ApiClientProvider, createApiClient } from '@repo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';

import { AuthScreen } from '../../src/screens/authScreen';

type StoredUser = { id: string; name: string; email: string; createdAt: string };

function createFakeApi(
  options: { failList?: boolean; duplicate?: boolean; failCreate?: boolean } = {}
) {
  const users: StoredUser[] = [];
  const posts: unknown[] = [];

  const fetchMock = jest.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';

    if (method === 'POST') {
      const body = JSON.parse(String(init?.body));
      posts.push(body);

      if (options.duplicate) {
        return Response.json(
          { error: { code: 'email_taken', message: 'This email is already registered' } },
          { status: 409 }
        );
      }

      if (options.failCreate) {
        return Response.json(
          { error: { code: 'internal_error', message: 'Something went wrong' } },
          { status: 500 }
        );
      }

      const user = {
        id: '0b9c1c9e-6f0e-4a63-a6c3-3e9f1f8a2a11',
        name: body.name,
        email: body.email,
        createdAt: '2026-12-01T10:00:00.000Z',
      };
      users.push(user);

      return Response.json(user, { status: 201 });
    }

    if (options.failList) {
      return Response.json(
        { error: { code: 'internal_error', message: 'Something went wrong' } },
        { status: 500 }
      );
    }

    return Response.json({ users });
  });

  return { fetchMock, posts };
}

const queryClients: QueryClient[] = [];

afterEach(async () => {
  await act(async () => {
    await Promise.resolve();
  });
  queryClients.splice(0).forEach((queryClient) => queryClient.clear());
});

function renderScreen(api: ReturnType<typeof createFakeApi>) {
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { gcTime: 0, retry: false } },
  });
  queryClients.push(queryClient);
  const client = createApiClient('http://api.test', { fetch: api.fetchMock });

  function Wrapper({ children }: PropsWithChildren) {
    return (
      <QueryClientProvider client={queryClient}>
        <ApiClientProvider client={client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    );
  }

  return render(<AuthScreen />, { wrapper: Wrapper });
}

describe('AuthScreen', () => {
  it('shows the empty state when no users are saved', async () => {
    await renderScreen(createFakeApi());

    expect(await screen.findByText('No users yet.')).toBeOnTheScreen();
  });

  it('shows validation errors and does not call the API for invalid input', async () => {
    const api = createFakeApi();
    await renderScreen(api);
    await screen.findByText('No users yet.');

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Name is required')).toBeOnTheScreen();
    expect(screen.getByText('Enter a valid email address')).toBeOnTheScreen();
    expect(api.posts).toHaveLength(0);
  });

  it('saves a user, clears the form and refreshes the list', async () => {
    const api = createFakeApi();
    await renderScreen(api);
    await screen.findByText('No users yet.');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Asha Rao');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'Asha@Example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Saved.')).toBeOnTheScreen();
    expect(api.posts).toEqual([{ name: 'Asha Rao', email: 'asha@example.com' }]);
    expect(await screen.findByText('asha@example.com')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('');
  });

  it('shows an inline error when the email is already registered', async () => {
    await renderScreen(createFakeApi({ duplicate: true }));
    await screen.findByText('No users yet.');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Asha');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'asha@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('This email is already registered')).toBeOnTheScreen();
  });

  it('keeps the form values and shows a generic error when saving fails', async () => {
    await renderScreen(createFakeApi({ failCreate: true }));
    await screen.findByText('No users yet.');

    await fireEvent.changeText(screen.getByLabelText('Name'), 'Asha');
    await fireEvent.changeText(screen.getByLabelText('Email'), 'asha@example.com');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Could not save. Please try again.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Name').props.value).toBe('Asha');
  });

  it('shows a retry action when the list fails to load', async () => {
    await renderScreen(createFakeApi({ failList: true }));

    expect(await screen.findByText('Could not load users.')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.getByText('Could not load users.')).toBeOnTheScreen());
  });
});
