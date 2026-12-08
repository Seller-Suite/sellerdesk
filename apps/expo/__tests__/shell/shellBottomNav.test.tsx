import { fireEvent, render, screen } from '@testing-library/react-native';

import { ShellBottomNav } from '../../src/shell/shellBottomNav';

// The bar and the More menu only take the navigation callback, so the router is not needed here.
describe('ShellBottomNav', () => {
  it('shows only a More tab while no primary module is built yet', async () => {
    await render(
      <ShellBottomNav activeModuleKey={undefined} bottomInset={0} onNavigate={jest.fn()} />
    );

    expect(screen.getByRole('tab', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'Inbox' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Orders' })).toBeNull();
  });

  it('opens a More menu that lists only the built modules', async () => {
    await render(
      <ShellBottomNav activeModuleKey={undefined} bottomInset={0} onNavigate={jest.fn()} />
    );

    await fireEvent.press(screen.getByRole('tab', { name: 'More' }));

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

    await fireEvent.press(screen.getByRole('tab', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(onNavigate).toHaveBeenCalledWith('/account-settings');
  });

  it('highlights More while the open screen belongs to the More menu', async () => {
    await render(
      <ShellBottomNav activeModuleKey="settings" bottomInset={0} onNavigate={jest.fn()} />
    );

    expect(screen.getByRole('tab', { name: 'More' })).toBeSelected();
  });
});
