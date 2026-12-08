import { authClient } from '@/lib/authClient';
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import { AccountControl } from '../../src/shell/accountControl';
import { ACME_WORKSPACE, createTestQueryClient } from '../utils/shellTestProviders';

jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: { user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' } },
    })),
    signOut: jest.fn(),
  },
}));

// Renders the control with a query client, the only provider it needs.
async function renderAccountControl() {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  await render(<AccountControl />, { wrapper });
  return { queryClient };
}

describe('AccountControl', () => {
  beforeEach(() => jest.clearAllMocks());

  it('signs out from its menu and clears the cached data of the person who left', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({ data: { success: true }, error: null });
    const { queryClient } = await renderAccountControl();
    queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 3 });

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => expect(authClient.signOut).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toBeUndefined()
    );
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the cache and says so when the sign out is refused', async () => {
    jest.mocked(authClient.signOut).mockResolvedValue({
      data: null,
      error: { status: 500, statusText: 'Internal Server Error', message: 'Failed' },
    });
    const { queryClient } = await renderAccountControl();
    queryClient.setQueryData(['inbox', 'counts', ACME_WORKSPACE.id], { unread: 3 });

    await fireEvent.press(await screen.findByRole('button', { name: 'Account: Asha Rao' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign out. Please try again.'
    );
    expect(queryClient.getQueryData(['inbox', 'counts', ACME_WORKSPACE.id])).toEqual({ unread: 3 });
  });
});
