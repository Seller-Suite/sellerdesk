import { fireEvent, render, screen } from '@testing-library/react-native';

import { ShellBottomNav } from '../../src/shell/shellBottomNav';

// The bar and the More menu only take the navigation callback, so the router is not needed here.
describe('ShellBottomNav', () => {
  it('shows only a More menu button while no primary module is built yet', async () => {
    await render(
      <ShellBottomNav activeModuleKey={undefined} bottomInset={0} onNavigate={jest.fn()} />
    );

    expect(screen.getByRole('button', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'More' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Inbox' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Orders' })).toBeNull();
  });

  it('opens a More menu that lists only the built modules', async () => {
    await render(
      <ShellBottomNav activeModuleKey={undefined} bottomInset={0} onNavigate={jest.fn()} />
    );

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByRole('menuitem', { name: 'Overview' })).toBeOnTheScreen();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeOnTheScreen();
    expect(screen.queryByRole('menuitem', { name: 'Invoices & Payments' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Reports & Analytics' })).toBeNull();
  });

  it('navigates to the module chosen from the More menu', async () => {
    const onNavigate = jest.fn();
    await render(
      <ShellBottomNav activeModuleKey={undefined} bottomInset={0} onNavigate={onNavigate} />
    );

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(onNavigate).toHaveBeenCalledWith('/account-settings');
  });

  it('reports the More menu button as collapsed until its menu is opened', async () => {
    await render(
      <ShellBottomNav activeModuleKey="settings" bottomInset={0} onNavigate={jest.fn()} />
    );

    expect(screen.getByRole('button', { name: 'More' })).toBeCollapsed();
  });
});
