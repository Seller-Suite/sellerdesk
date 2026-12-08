import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { ShellSidebar } from '../../src/shell/shellSidebar';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
} from '../utils/shellTestProviders';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
}));

// The footer shows the signed-in person, so the session is a fixed fixture here.
jest.mock('@/lib/authClient', () => ({
  authClient: {
    useSession: jest.fn(() => ({
      data: { user: { id: 'user-seller-1', name: 'Asha Rao', email: 'asha@example.test' } },
    })),
    signOut: jest.fn(),
  },
}));

// Renders the sidebar inside the workspace provider it needs for the business switcher.
function renderSidebar(activeModuleKey: string | undefined, onNavigate = jest.fn()) {
  const { storage } = createMemoryStorage();
  const wrapper = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces: [ACME_WORKSPACE],
  });
  return render(<ShellSidebar activeModuleKey={activeModuleKey} onNavigate={onNavigate} />, {
    wrapper,
  });
}

describe('ShellSidebar', () => {
  it('lists only the built modules, under the Workspace heading, with no Growth heading yet', async () => {
    await renderSidebar(undefined);

    expect(screen.getByRole('link', { name: 'Overview' })).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: 'Settings' })).toBeOnTheScreen();
    expect(screen.getByText('Workspace')).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Unified Inbox' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Orders' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Automations' })).toBeNull();
    expect(screen.queryByText('Growth')).toBeNull();
  });

  it('marks the module of the open screen as selected', async () => {
    await renderSidebar('overview');

    expect(screen.getByRole('link', { name: 'Overview' })).toBeSelected();
    expect(screen.getByRole('link', { name: 'Settings' })).not.toBeSelected();
  });

  it('navigates to the route of the link that was pressed', async () => {
    const onNavigate = jest.fn();
    await renderSidebar(undefined, onNavigate);

    await fireEvent.press(screen.getByRole('link', { name: 'Overview' }));
    await fireEvent.press(screen.getByRole('link', { name: 'Settings' }));

    expect(onNavigate).toHaveBeenNthCalledWith(1, '/home');
    expect(onNavigate).toHaveBeenNthCalledWith(2, '/account-settings');
  });

  it('collapses to an icon rail that keeps every link named, and expands again', async () => {
    await renderSidebar('overview');

    await fireEvent.press(screen.getByRole('button', { name: 'Collapse sidebar' }));

    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeOnTheScreen();
    expect(screen.queryByText('Overview')).toBeNull();
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(screen.getByRole('link', { name: 'Overview' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Expand sidebar' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeOnTheScreen()
    );
    expect(screen.getByText('Overview')).toBeOnTheScreen();
  });

  it('gives the account control the signed-in person’s name', async () => {
    await renderSidebar(undefined);

    expect(screen.getByRole('button', { name: 'Account: Asha Rao' })).toBeOnTheScreen();
  });
});
