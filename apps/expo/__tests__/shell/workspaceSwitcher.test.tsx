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

  it('keeps a long workspace name accessible while truncating both labels', async () => {
    const name = 'An exceptionally long workspace name that exceeds the mobile header width';
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [{ ...ACME_WORKSPACE, name }],
    });
    await render(<WorkspaceSwitcher inHeader />, { wrapper });
    const trigger = await screen.findByRole('button', { name: `Switch business: ${name}` });
    expect(screen.getByText(name)).toHaveProp('ellipsizeMode', 'tail');
    await fireEvent.press(trigger);
    expect(await screen.findByRole('menuitem', { name })).toBeOnTheScreen();
    for (const label of screen.getAllByText(name)) {
      expect(label).toHaveProp('numberOfLines', 1);
      expect(label).toHaveProp('ellipsizeMode', 'tail');
    }
  });

  it('shows only the business name in the card variant', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceSwitcher isCard />, { wrapper });

    expect(await screen.findByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
    expect(screen.getByText('Acme')).toBeOnTheScreen();
    expect(screen.queryByText('Business Workspace')).toBeNull();
  });

  it('leaves out the caption in the plain variant', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceSwitcher />, { wrapper });

    expect(await screen.findByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
    expect(screen.queryByText('Business Workspace')).toBeNull();
  });

  it('shows only the avatar when compact, and keeps the business name for screen readers', async () => {
    const { storage } = createMemoryStorage();
    const wrapper = createShellTestWrapper({
      queryClient: createTestQueryClient(),
      storage,
      workspaces: [ACME_WORKSPACE],
    });

    await render(<WorkspaceSwitcher isCompact />, { wrapper });

    expect(await screen.findByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
    expect(screen.queryByText('Acme')).toBeNull();
    expect(screen.queryByText('Business Workspace')).toBeNull();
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
