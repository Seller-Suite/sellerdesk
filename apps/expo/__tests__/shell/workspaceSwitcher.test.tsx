import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { WorkspaceSwitcher } from '../../src/shell/workspaceSwitcher';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
  GLOBEX_WORKSPACE,
} from '../utils/shellTestProviders';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, navigate: jest.fn(), replace: jest.fn() }),
}));

describe('WorkspaceSwitcher', () => {
  beforeEach(() => jest.clearAllMocks());

  it('names the current business on the button that opens the switcher', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });

    await render(<WorkspaceSwitcher />, { wrapper });

    expect(await screen.findByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
  });

  it('lists every business and the Create business entry in its menu', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });
    await render(<WorkspaceSwitcher />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));

    expect(await screen.findByRole('menuitem', { name: 'Acme' })).toBeOnTheScreen();
    expect(screen.getByRole('menuitem', { name: 'Globex' })).toBeOnTheScreen();
    expect(screen.getByRole('menuitem', { name: 'Create business' })).toBeOnTheScreen();
  });

  it('switches to a business from the menu and remembers it', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });
    await render(<WorkspaceSwitcher />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Globex' }));

    expect(
      await screen.findByRole('button', { name: 'Switch business: Globex' })
    ).toBeOnTheScreen();
    await waitFor(() => expect(storage.write).toHaveBeenCalledTimes(1));
  });

  it('opens business setup from Create business, and leaves the current business alone', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE, GLOBEX_WORKSPACE],
    });
    await render(<WorkspaceSwitcher />, { wrapper });

    await fireEvent.press(await screen.findByRole('button', { name: 'Switch business: Acme' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Create business' }));

    expect(mockPush).toHaveBeenCalledWith('/workspace/create');
    expect(screen.getByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
  });

  it('shows nothing when the person has no business', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [],
    });

    await act(async () => {
      await render(<WorkspaceSwitcher />, { wrapper });
    });

    expect(screen.queryByRole('button', { name: /Switch business/ })).toBeNull();
  });
});
