import { fireEvent, render, screen } from '@testing-library/react-native';
import { ApiError } from '@repo/api-client';

import { AdminUsersScreen } from '../../src/screens/adminUsersScreen';

const mockUseUsers = jest.fn();
jest.mock('../../src/hooks/useUsers', () => ({
  /** Supplies the query state observed by this screen. */
  useUsers: (adminId: string, page: number) => mockUseUsers(adminId, page),
}));

it('paginates the user list and shows account status and empty pages', async () => {
  mockUseUsers.mockImplementation((_adminId, page) => {
    return {
      data:
        page === 1
          ? {
              users: [
                {
                  id: '1',
                  name: 'Asha',
                  email: 'asha@example.test',
                  role: 'admin',
                  emailVerified: true,
                },
                {
                  id: '2',
                  name: 'Dev',
                  email: 'dev@example.test',
                  role: 'user',
                  emailVerified: false,
                },
              ],
              hasNextPage: true,
            }
          : { users: [], hasNextPage: false },
    };
  });
  await render(<AdminUsersScreen adminId="admin" />);
  expect(screen.getByText('Email unverified')).toBeOnTheScreen();
  expect(screen.getByText('Admin')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByText('No users on this page.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Previous page' }));
  expect(screen.getByText('Asha')).toBeOnTheScreen();
});

it('shows loading, retryable errors, and authorization errors', async () => {
  const refetch = jest.fn();
  mockUseUsers.mockReturnValue({ isPending: true });
  const view = await render(<AdminUsersScreen adminId="admin" />);
  expect(screen.getByText('Loading users…')).toBeOnTheScreen();

  mockUseUsers.mockReturnValue({ error: new Error('offline'), refetch });
  await view.rerender(<AdminUsersScreen adminId="admin" />);
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledTimes(1);

  mockUseUsers.mockReturnValue({ error: new ApiError(403, 'FORBIDDEN', 'Forbidden') });
  await view.rerender(<AdminUsersScreen adminId="admin" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Administrator access required.');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
});
