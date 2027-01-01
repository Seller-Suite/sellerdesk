import { ToastProvider } from '@repo/ui';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { PropsWithChildren, ReactElement } from 'react';
import { Platform } from 'react-native';

import { ShellSidebar } from '../../src/shell/shellSidebar';
import {
  ACME_WORKSPACE,
  createMemoryStorage,
  createShellTestWrapper,
  createTestQueryClient,
} from '../utils/shellTestProviders';

// On iOS a toast queues a VoiceOver announcement on a timer that can outlive the test environment; these tests check the toast text, so they run as Android.
const platformReplacement = jest.replaceProperty(Platform, 'OS', 'android');
afterAll(() => platformReplacement.restore());

const mockLinkProps = jest.fn();

// Stands in for Expo Router's Link with asChild: the child receives the href and the link role, as Slot passes them on.
jest.mock('expo-router', () => {
  const { cloneElement } = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ push: jest.fn(), navigate: jest.fn(), replace: jest.fn() }),
    Link: ({
      href,
      replace,
      children,
    }: {
      href: string;
      replace?: boolean;
      children: ReactElement<Record<string, unknown>>;
    }) => {
      mockLinkProps({ href, replace });
      return cloneElement(children, { href, role: 'link' });
    },
  };
});

// Labels of the sidebar in the order Figma shows them: the business switcher on top, the ten modules, then the collapse toggle at the bottom.
const SIDEBAR_LABELS_IN_ORDER = [
  'Switch business: Acme',
  'Overview',
  'Unified Inbox',
  'Orders',
  'Products',
  'Inventory',
  'Customers',
  'Invoices & Payments',
  'Automations',
  'Reports & Analytics',
  'Settings',
  'Collapse sidebar',
];

// The element type that the screen's label queries return.
type RenderedElement = ReturnType<typeof screen.getAllByLabelText>[number];

// Reads the accessibility label of a rendered element, so a test can compare the order of a list.
function readAccessibilityLabel(element: RenderedElement): string | undefined {
  const label: unknown = element.props.accessibilityLabel;
  return typeof label === 'string' ? label : undefined;
}

// Builds one exact-match pattern for the given labels, so a single query returns them in the order they are rendered.
function buildExactLabelPattern(labels: readonly string[]): RegExp {
  const escapedLabels = labels.map((label) => label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^(?:${escapedLabels.join('|')})$`);
}

// Builds the wrapper the sidebar needs: toasts for its coming-soon rows, around the workspace provider its business switcher reads.
function createSidebarWrapper() {
  const { storage } = createMemoryStorage();
  const ShellProviders = createShellTestWrapper({
    queryClient: createTestQueryClient(),
    storage,
    workspaces: [ACME_WORKSPACE],
  });

  // Provides the toast and workspace contexts around the sidebar under test.
  return function SidebarTestWrapper({ children }: PropsWithChildren) {
    return (
      <ToastProvider>
        <ShellProviders>{children}</ShellProviders>
      </ToastProvider>
    );
  };
}

// Renders the sidebar inside the providers its rows and business switcher need.
async function renderSidebar(activeModuleKey: string | undefined) {
  await render(<ShellSidebar activeModuleKey={activeModuleKey} />, {
    wrapper: createSidebarWrapper(),
  });
}

describe('ShellSidebar', () => {
  beforeEach(() => jest.clearAllMocks());

  it('renders the business switcher, then the ten modules in Figma order, then the collapse toggle', async () => {
    await renderSidebar(undefined);

    const renderedLabels = screen
      .getAllByLabelText(buildExactLabelPattern(SIDEBAR_LABELS_IN_ORDER))
      .map(readAccessibilityLabel);

    expect(renderedLabels).toEqual(SIDEBAR_LABELS_IN_ORDER);
    expect(screen.queryByText('Workspace')).toBeNull();
    expect(screen.queryByText('Growth')).toBeNull();
  });

  it('shows the business switcher without a subtitle', async () => {
    await renderSidebar(undefined);

    expect(screen.getByRole('button', { name: 'Switch business: Acme' })).toBeOnTheScreen();
    expect(screen.queryByText('Business Workspace')).toBeNull();
  });

  it('marks the module of the open screen as selected', async () => {
    await renderSidebar('overview');

    expect(screen.getByRole('link', { name: 'Overview' })).toBeSelected();
    expect(screen.getByRole('link', { name: 'Settings' })).not.toBeSelected();
  });

  it('gives each built module a real route link that replaces the current screen', async () => {
    await renderSidebar(undefined);

    expect(screen.getByRole('link', { name: 'Overview' })).toHaveProp('href', '/home');
    expect(screen.getByRole('link', { name: 'Unified Inbox' })).toHaveProp('href', '/inbox');
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveProp('href', '/settings');
    expect(screen.getByRole('link', { name: 'Reports & Analytics' })).toHaveProp(
      'href',
      '/reports'
    );
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/home', replace: true });
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/inbox', replace: true });
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/settings', replace: true });
    expect(mockLinkProps).toHaveBeenCalledWith({ href: '/reports', replace: true });
  });

  it('gives each planned module a button rather than a link, because it has no screen yet', async () => {
    await renderSidebar(undefined);

    expect(screen.getByRole('link', { name: 'Orders' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Invoices & Payments' })).toBeOnTheScreen();
    expect(screen.queryByRole('link', { name: 'Invoices & Payments' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Orders' })).toHaveProp('href', '/orders');
    expect(screen.getByRole('link', { name: 'Products' })).toHaveProp('href', '/products');
    expect(screen.getByRole('link', { name: 'Inventory' })).toHaveProp('href', '/inventory');
  });

  it('says a planned module is coming soon when its row is pressed', async () => {
    await renderSidebar(undefined);

    await fireEvent.press(screen.getByRole('button', { name: 'Invoices & Payments' }));

    expect(await screen.findByText('Invoices & Payments is coming soon.')).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: 'Orders' })).toBeOnTheScreen();
  });

  it('collapses to an icon rail that keeps every row named, and expands again', async () => {
    await renderSidebar('overview');

    await fireEvent.press(screen.getByRole('button', { name: 'Collapse sidebar' }));

    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeOnTheScreen();
    expect(screen.queryByText('Overview')).toBeNull();
    expect(screen.queryByText('Unified Inbox')).toBeNull();
    expect(screen.queryByText('Business Workspace')).toBeNull();
    expect(screen.getByRole('link', { name: 'Overview' })).toBeOnTheScreen();
    expect(screen.getByRole('link', { name: 'Orders' })).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Expand sidebar' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Collapse sidebar' })).toBeOnTheScreen()
    );
    expect(screen.getByText('Overview')).toBeOnTheScreen();
  });

  it('keeps the account control out of the sidebar, because it lives in the header', async () => {
    await renderSidebar(undefined);

    expect(screen.queryByRole('button', { name: /^Account:/ })).toBeNull();
  });
});
