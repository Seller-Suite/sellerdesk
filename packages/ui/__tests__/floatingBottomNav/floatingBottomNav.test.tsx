import { fireEvent, render, screen } from '@testing-library/react-native';

import { FloatingBottomNav, type FloatingBottomNavItem } from '../../src/floatingBottomNav';

// Tabs used by most tests: Inbox has a count, Orders has none, and Products has zero.
const TABS: FloatingBottomNavItem[] = [
  { key: 'inbox', label: 'Inbox', icon: 'messageCircle', badgeCount: 3 },
  { key: 'orders', label: 'Orders', icon: 'shoppingBag' },
  { key: 'products', label: 'Products', icon: 'package', badgeCount: 0 },
];

// Renders the nav with the given tabs and active key; onSelect is a mock so tests can check the chosen key.
function renderNav(
  items: FloatingBottomNavItem[] = TABS,
  activeKey = 'inbox',
  onSelect = jest.fn()
) {
  return render(<FloatingBottomNav activeKey={activeKey} items={items} onSelect={onSelect} />);
}

describe('FloatingBottomNav', () => {
  it('renders a tablist with one tab per item it is given', async () => {
    await renderNav();

    expect(screen.getByLabelText('Main navigation').props.accessibilityRole).toBe('tablist');
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('marks only the active tab as selected', async () => {
    await renderNav(TABS, 'orders');

    expect(screen.getByRole('tab', { name: 'Orders', selected: true })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Products', selected: false })).toBeOnTheScreen();
  });

  it('selects the pressed tab by its key', async () => {
    const onSelect = jest.fn();
    await renderNav(TABS, 'inbox', onSelect);

    await fireEvent.press(screen.getByRole('tab', { name: 'Orders' }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('orders');
  });

  it('shows the count in the badge and in the tab name when the count is above zero', async () => {
    await renderNav();

    expect(screen.getByText('3')).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Inbox, 3' })).toBeOnTheScreen();
  });

  it('shows no badge for a missing or zero count', async () => {
    await renderNav();

    expect(screen.queryByText('0')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Orders' })).toBeOnTheScreen();
    expect(screen.getByRole('tab', { name: 'Products' })).toBeOnTheScreen();
  });

  it('shows 99 as itself and anything above it as 99+', async () => {
    const { rerender } = await renderNav([
      { key: 'inbox', label: 'Inbox', icon: 'messageCircle', badgeCount: 99 },
    ]);
    expect(screen.getByText('99')).toBeOnTheScreen();

    await rerender(
      <FloatingBottomNav
        activeKey="inbox"
        items={[{ key: 'inbox', label: 'Inbox', icon: 'messageCircle', badgeCount: 120 }]}
        onSelect={jest.fn()}
      />
    );
    expect(screen.getByText('99+')).toBeOnTheScreen();
    expect(screen.queryByText('120')).toBeNull();
  });

  it('keeps every tab at least 44 pt tall and wide', async () => {
    await renderNav();

    const className: string = screen.getByRole('tab', { name: 'Orders' }).props.className;

    expect(className).toContain('min-h-11');
    expect(className).toContain('min-w-11');
  });

  it('renders a menu item as a button, not a tab, and reports whether its menu is open', async () => {
    await renderNav([
      ...TABS,
      { key: 'more', label: 'More', icon: 'ellipsis', opensMenu: true, isMenuOpen: true },
    ]);

    const more = screen.getByRole('button', { name: 'More' });
    expect(more.props.accessibilityState).toMatchObject({ expanded: true });
    expect(more.props['aria-haspopup']).toBe('menu');
    expect(screen.queryByRole('tab', { name: 'More' })).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });

  it('reports a menu item as collapsed while its menu is closed', async () => {
    await renderNav([{ key: 'more', label: 'More', icon: 'ellipsis', opensMenu: true }]);

    const more = screen.getByRole('button', { name: 'More' });
    expect(more.props.accessibilityState).toMatchObject({ expanded: false });
  });

  it('keeps route tabs free of the menu popup attribute', async () => {
    await renderNav([...TABS, { key: 'more', label: 'More', icon: 'ellipsis', opensMenu: true }]);

    expect(screen.getByRole('tab', { name: 'Orders' }).props['aria-haspopup']).toBeUndefined();
  });

  it('reports the key of a pressed menu item so the shell can open its menu', async () => {
    const onSelect = jest.fn();
    await renderNav(
      [...TABS, { key: 'more', label: 'More', icon: 'ellipsis', opensMenu: true }],
      'inbox',
      onSelect
    );

    await fireEvent.press(screen.getByRole('button', { name: 'More' }));

    expect(onSelect).toHaveBeenCalledWith('more');
  });

  it('applies the bottom safe-area inset as padding below the pill', async () => {
    await render(
      <FloatingBottomNav activeKey="inbox" bottomInset={34} items={TABS} onSelect={jest.fn()} />
    );

    expect(screen.getByTestId('floating-bottom-nav-inset').props.style).toEqual({
      paddingBottom: 34,
    });
  });
});
