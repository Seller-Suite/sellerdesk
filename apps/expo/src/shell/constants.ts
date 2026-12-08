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

// Stable empty list for the provider while the workspaces are still loading, so it does not change identity on each render.
export const NO_WORKSPACES: readonly WorkspaceListItem[] = [];

// Width of the desktop sidebar when it is open and when it is collapsed to its icon rail.
export const SIDEBAR_EXPANDED_CLASSES = 'w-64';
export const SIDEBAR_COLLAPSED_CLASSES = 'w-16';

// Heading of each sidebar group; a group heading is shown only while the sidebar is open.
export const SIDEBAR_SECTION_HEADINGS = {
  workspace: shellStrings.sectionWorkspace,
  growth: shellStrings.sectionGrowth,
} as const;

// Row of the sidebar: a 44 pt target that fills the width and keeps its icon and label on one line.
export const SIDEBAR_ROW_CLASSES = 'min-h-11 flex-row items-center gap-3 rounded-md px-3';

// Selected row surface, the same accent as the selected inbox row.
export const SIDEBAR_ROW_SELECTED_CLASSES = 'bg-accent';

// Shell navigation model. Planned modules carry no href; each built module gets its screen route here and nowhere else.
export const SHELL_MODULES: readonly ShellModule[] = [
  {
    key: 'overview',
    label: shellStrings.navOverview,
    icon: 'house',
    section: 'workspace',
    mobileTab: 'more',
    isBuilt: true,
    href: '/home',
  },
  {
    key: 'inbox',
    label: shellStrings.navUnifiedInbox,
    shortLabel: shellStrings.navInbox,
    icon: 'messageCircle',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: false,
  },
  {
    key: 'orders',
    label: shellStrings.navOrders,
    icon: 'shoppingBag',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: false,
  },
  {
    key: 'products',
    label: shellStrings.navProducts,
    shortLabel: shellStrings.navProductsShort,
    icon: 'package',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: false,
  },
  {
    key: 'customers',
    label: shellStrings.navCustomers,
    icon: 'users',
    section: 'workspace',
    mobileTab: 'primary',
    isBuilt: false,
  },
  {
    key: 'invoices',
    label: shellStrings.navInvoices,
    icon: 'fileText',
    section: 'workspace',
    mobileTab: 'more',
    isBuilt: false,
  },
  {
    key: 'automations',
    label: shellStrings.navAutomations,
    icon: 'slidersHorizontal',
    section: 'growth',
    mobileTab: 'more',
    isBuilt: false,
  },
  {
    key: 'reports',
    label: shellStrings.navReports,
    icon: 'layers',
    section: 'growth',
    mobileTab: 'more',
    isBuilt: false,
  },
  {
    key: 'settings',
    label: shellStrings.navSettings,
    icon: 'settings',
    section: 'footer',
    mobileTab: 'more',
    isBuilt: true,
    href: '/account-settings',
  },
];
