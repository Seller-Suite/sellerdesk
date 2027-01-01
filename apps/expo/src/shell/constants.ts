import { Platform } from 'react-native';
import type { WorkspaceListItem } from '@repo/contracts';

import { shellStrings } from './strings';
import type { ShellModule } from './types';

// Prefix of the per-user key that keeps the selected business. SecureStore keys allow only letters, digits, "." "-" and "_".
export const SELECTED_WORKSPACE_STORAGE_PREFIX = 'sellerdesk.selectedWorkspace.v1';

// Key of the More tab in the mobile bar; it is not a module, so it cannot collide with a module key.
export const SHELL_MORE_KEY = 'more';

// Key of the Create business row in the business switcher; business ids are UUIDs, so it cannot collide with one.
export const SWITCHER_CREATE_BUSINESS_KEY = 'create-business';

// Key of the sign-out row in the account menu.
export const ACCOUNT_SIGN_OUT_KEY = 'sign-out';

// Stable empty list the host passes while no list is available (loading, refused or inactive), so it does not change identity on each render.
// By identity it means "list unavailable": it never retires a business, while any other list, even an empty one, is the authoritative membership.
export const NO_WORKSPACES: readonly WorkspaceListItem[] = [];

// Width of the desktop sidebar when it is open and when it is collapsed to its icon rail.
export const SIDEBAR_EXPANDED_CLASSES = Platform.OS === 'web' ? 'w-58' : 'w-69';
export const SIDEBAR_COLLAPSED_CLASSES = 'w-16';

// Row of the sidebar: a compact web row or native touch target that fills the width and keeps its icon and label on one line.
export const SIDEBAR_ROW_CLASSES =
  Platform.OS === 'web'
    ? 'min-h-10 flex-row items-center gap-2 rounded-md px-2'
    : 'min-h-12 flex-row items-center gap-3 rounded-md px-3';

// Space the mobile floating bottom nav takes above the safe-area inset (the pill plus its gap), kept free under toasts.
export const SHELL_BOTTOM_NAV_CLEARANCE = 72;

// Height of the desktop global header, from the Figma frame.
export const SHELL_HEADER_HEIGHT_CLASSES = Platform.OS === 'web' ? 'h-16' : 'h-19';

// Selected row surface, the same accent as the selected inbox row.
export const SIDEBAR_ROW_SELECTED_CLASSES = 'bg-accent';

// Shell navigation model, in the order of the Figma sidebar. Planned modules carry no href and show a coming-soon message when selected;
// each built module gets its screen route here and nowhere else.
export const SHELL_MODULES: readonly ShellModule[] = [
  {
    key: 'overview',
    label: shellStrings.navOverview,
    icon: 'house',
    mobileTab: 'more',
    isBuilt: true,
    href: '/home',
  },
  {
    key: 'inbox',
    label: shellStrings.navUnifiedInbox,
    shortLabel: shellStrings.navInbox,
    icon: 'messageCircle',
    mobileTab: 'primary',
    isBuilt: true,
    href: '/inbox',
  },
  {
    key: 'orders',
    label: shellStrings.navOrders,
    icon: 'package',
    mobileTab: 'primary',
    isBuilt: true,
    href: '/orders',
  },
  {
    key: 'products',
    label: shellStrings.navProducts,
    shortLabel: shellStrings.navProductsShort,
    icon: 'layers',
    mobileTab: 'primary',
    isBuilt: true,
    href: '/products',
  },
  {
    key: 'inventory',
    label: shellStrings.navInventory,
    icon: 'package',
    mobileTab: 'more',
    isBuilt: true,
    href: '/inventory',
  },
  {
    key: 'customers',
    label: shellStrings.navCustomers,
    icon: 'users',
    mobileTab: 'primary',
    isBuilt: true,
    href: '/customers',
  },
  {
    key: 'invoices',
    label: shellStrings.navInvoices,
    icon: 'fileText',
    mobileTab: 'more',
    isBuilt: false,
  },
  {
    key: 'automations',
    label: shellStrings.navAutomations,
    icon: 'zap',
    mobileTab: 'more',
    isBuilt: false,
  },
  {
    key: 'reports',
    label: shellStrings.navReports,
    icon: 'chartColumn',
    mobileTab: 'more',
    isBuilt: true,
    href: '/reports',
  },
  {
    key: 'settings',
    label: shellStrings.navSettings,
    icon: 'settings',
    mobileTab: 'more',
    isBuilt: true,
    href: '/settings',
  },
];
