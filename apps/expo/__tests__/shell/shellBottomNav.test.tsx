import { ToastProvider } from '@repo/ui';
import { fireEvent, render, screen } from '@testing-library/react-native';
import type { PropsWithChildren } from 'react';
import { Platform } from 'react-native';

import { ShellBottomNav } from '../../src/shell/shellBottomNav';

// On iOS a toast queues a VoiceOver announcement on a timer that can outlive the test environment; these tests check the toast text, so they run as Android.
const platformReplacement = jest.replaceProperty(Platform, 'OS', 'android');
afterAll(() => platformReplacement.restore());

// The element type that the screen's role queries return.
type RenderedElement = ReturnType<typeof screen.getAllByRole>[number];

// Reads the accessibility label of a rendered element, so a test can compare the order of a bar or a menu.
function readAccessibilityLabel(element: RenderedElement): string | undefined {
  const label: unknown = element.props.accessibilityLabel;
  return typeof label === 'string' ? label : undefined;
}

// Gives the bar and its More menu the toast provider that their coming-soon items use.
function ToastTestWrapper({ children }: PropsWithChildren) {
  return <ToastProvider>{children}</ToastProvider>;
}

// Renders the bar with the given active module, and returns the navigation callback so a test can check what was opened.
async function renderBottomNav(activeModuleKey: string | undefined) {
  const onNavigate = jest.fn();
  await render(
    <ShellBottomNav activeModuleKey={activeModuleKey} bottomInset={0} onNavigate={onNavigate} />,
    { wrapper: ToastTestWrapper }
  );
  return { onNavigate };
}

// The bar and the More menu only take the navigation callback, so the router is not needed here.
describe('ShellBottomNav', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shows the four primary tabs in order, then the More button', async () => {
    await renderBottomNav(undefined);

    const tabLabels = screen.getAllByRole('tab').map(readAccessibilityLabel);

    expect(tabLabels).toEqual(['Inbox', 'Orders', 'Products', 'Customers']);
    expect(screen.getByRole('button', { name: 'More' })).toBeOnTheScreen();
    expect(screen.queryByRole('tab', { name: 'More' })).toBeNull();
  });

  it('opens a More menu that lists the modules that are not on the bar, in order', async () => {
    await renderBottomNav(undefined);

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));

    const menuLabels = (await screen.findAllByRole('menuitem')).map(readAccessibilityLabel);
    expect(menuLabels).toEqual([
      'Overview',
      'Inventory',
      'Invoices & Payments',
      'Automations',
      'Reports & Analytics',
      'Settings',
    ]);
  });

  it('opens a built tab through the navigation callback', async () => {
    const { onNavigate } = await renderBottomNav(undefined);

    await fireEvent.press(screen.getByRole('tab', { name: 'Inbox' }));

    expect(onNavigate).toHaveBeenCalledWith('/inbox');
    await fireEvent.press(screen.getByRole('tab', { name: 'Orders' }));
    expect(onNavigate).toHaveBeenCalledWith('/orders');
    await fireEvent.press(screen.getByRole('tab', { name: 'Products' }));
    expect(onNavigate).toHaveBeenCalledWith('/products');
  });

  it('says a planned tab is coming soon, and does not navigate', async () => {
    const { onNavigate } = await renderBottomNav(undefined);

    await fireEvent.press(screen.getByRole('tab', { name: 'Customers' }));

    expect(await screen.findByText('Customers is coming soon.')).toBeOnTheScreen();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('navigates to the built module chosen from the More menu', async () => {
    const { onNavigate } = await renderBottomNav(undefined);

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Settings' }));

    expect(onNavigate).toHaveBeenCalledWith('/account-settings');
    await fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Inventory' }));
    expect(onNavigate).toHaveBeenCalledWith('/inventory');
  });

  it('says a planned module chosen from the More menu is coming soon, and does not navigate', async () => {
    const { onNavigate } = await renderBottomNav(undefined);

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));
    await fireEvent.press(await screen.findByRole('menuitem', { name: 'Invoices & Payments' }));

    expect(await screen.findByText('Invoices & Payments is coming soon.')).toBeOnTheScreen();
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('marks the Inbox tab as selected on the inbox screen', async () => {
    await renderBottomNav('inbox');

    expect(screen.getByRole('tab', { name: 'Inbox' })).toBeSelected();
    expect(screen.getByRole('tab', { name: 'Orders' })).not.toBeSelected();
  });

  it('reports the More menu button as collapsed until its menu is opened', async () => {
    await renderBottomNav('settings');

    expect(screen.getByRole('button', { name: 'More' })).toBeCollapsed();

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));

    expect(await screen.findByRole('menuitem', { name: 'Settings' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'More' })).toBeExpanded();
  });
});
