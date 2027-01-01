import type { Permission, ReadinessCheckKey, ReadinessCheckState } from '@repo/contracts';

import type { OverviewDestination } from './types';

/** First part of every Overview query key; the authorization scope and the mounted view follow it. */
export const OVERVIEW_QUERY_KEY = 'workspace-overview';

/** The permission the setup readiness read requires on the server; the client only avoids asking without it. */
export const OVERVIEW_READINESS_PERMISSION: Permission = 'channels.manage';

/**
 * Overview's private panels use a browser-specific authority and connection proof. The root has a native
 * connectivity provider, but Overview does not yet bind its device lifecycle to that proof. Keep native
 * false until the module's exact native integration is validated; web uses its own observed events.
 */
export const OVERVIEW_NATIVE_CONNECTIVITY_PROVEN = false;

/** The paired actor-bound read-only route is mounted with the verified aggregate reader. Never fall back to the workspace-only GET. */
export const OVERVIEW_ACTOR_BOUND_READINESS_MOUNTED = true;
export function overviewActorBoundReadinessMounted(): boolean {
  return OVERVIEW_ACTOR_BOUND_READINESS_MOUNTED;
}

/** Window width, in points, from which the Overview shows two columns instead of one stack. */
export const OVERVIEW_TWO_COLUMN_MIN_WIDTH = 768;

/** Screens the Overview may link to, each shown only when the selected business grants its permission. Every href is an existing route. */
export const OVERVIEW_DESTINATIONS: readonly OverviewDestination[] = [
  {
    key: 'inbox',
    label: 'Unified Inbox',
    description: 'Conversations from your connected channels.',
    href: '/inbox',
    permission: 'inbox.read',
  },
  {
    key: 'orders',
    label: 'Orders',
    description: 'Order list and order details.',
    href: '/orders',
    permission: 'orders.read',
  },
  {
    key: 'products',
    label: 'Products',
    description: 'Catalog and variants.',
    href: '/products',
    permission: 'products.read',
  },
  {
    key: 'inventory',
    label: 'Inventory',
    description: 'Stock levels and movement history.',
    href: '/inventory',
    permission: 'products.read',
  },
  {
    key: 'customers',
    label: 'Customers',
    description: 'Customer directory.',
    href: '/customers',
    permission: 'inbox.read',
  },
  {
    key: 'members',
    label: 'Team',
    description: 'Members of this business and their roles.',
    href: '/members',
    permission: 'members.view',
  },
  {
    key: 'businessSettings',
    label: 'Business settings',
    description: 'Business profile.',
    href: '/business-settings',
    permission: 'workspace.settings',
  },
];

/** How each readiness check is named on screen, in the contract's display order. */
export const READINESS_CHECK_LABELS: Readonly<Record<ReadinessCheckKey, string>> = {
  webhookVerifyToken: 'Webhook verify token',
  appSecret: 'Meta app secret',
  secretsEncryption: 'Secrets encryption',
  receiveLoop: 'Message receive loop',
  channelConnected: 'Channel connected',
  receiptBacklog: 'Message backlog',
  deadReceipts: 'Undeliverable messages',
  providerPermissions: 'Meta permissions',
  appReview: 'Meta app review',
};

/** How each check state is named on screen. A check that needs a live Meta call is never reported as passed here. */
export const READINESS_STATE_LABELS: Readonly<Record<ReadinessCheckState, string>> = {
  ok: 'Passed',
  attention: 'Needs attention',
  not_checked: 'Not checked',
};

/** Every word shown on the Overview. */
export const OVERVIEW_STRINGS = {
  title: 'Overview',
  loading: 'Loading your overview',
  workspaceHeading: 'Business',
  workspaceName: 'Name',
  workspaceRole: 'Your role',
  workspaceTimezone: 'Timezone',
  noBusinessTitle: 'No business selected',
  noBusinessDescription: 'Choose or create a business to see its overview.',
  capabilitiesHeading: 'What is available now',
  capabilitiesNote:
    'Read just now. This does not authorize a later action; the server checks again each time.',
  capabilitiesCurrency: 'Currency',
  capabilitiesCurrencyMissing: 'Not set',
  capabilityCreateOrder: 'Create orders',
  capabilityCreateProduct: 'Add products',
  capabilityAdjustStock: 'Adjust stock',
  available: 'Available',
  unavailable: 'Not available',
  readinessHeading: 'Channel setup readiness',
  readinessUnverified:
    'Current channel setup checks are unavailable until a member-bound read can be verified.',
  readinessNotPermitted: 'Setup readiness is shown to members who can manage channels.',
  readinessReadAt: 'Checked',
  readinessChannels: 'Channels',
  readinessAttention: 'Something needs attention before messages can be relied on.',
  readinessLocalPassed:
    'SellerSet checks passed. Meta permissions and app review are not verified from here.',
  readinessReady: 'All checks passed, including Meta.',
  attentionHeading: 'Needs attention',
  attentionScope:
    'Current channel setup checks only. Business-wide activity and date-based totals are not available yet.',
  attentionMissingPermission: 'Channel setup checks are not available to your role.',
  attentionLoading: 'Checking current attention items',
  attentionOffline: 'Connect to refresh current attention items.',
  attentionCheckedAt: 'Attention checked',
  attentionUnavailable:
    'Current attention items could not be checked. See channel setup readiness below.',
  attentionEmpty: 'No attention flags in the current channel setup snapshot.',
  attentionUnchecked: 'Unchecked provider checks are not confirmed as passed.',
  attentionSource: 'Channel setup readiness',
  shortcutsQueueNotice: 'Open the relevant screen to review its current records and workflows.',
  shortcutsHeading: 'Go to',
  shortcutsEmpty: 'No screens are available to your role in this business yet.',
  open: 'Open',
  accountHeading: 'Account',
  accountSettings: 'Account settings',
  manageUsers: 'Manage users',
  signOut: 'Sign out',
  signOutFailed: 'Could not sign out. Please try again.',
  username: 'Username',
  loadFailedTitle: 'This could not be loaded.',
  retry: 'Try again',
  nativeUnavailableTitle: 'Business overview is not available on this device yet',
  nativeUnavailableDescription:
    'The private business overview is currently supported on the web app. Nothing from your business is requested or shown here. Your account stays available below.',
  offline: 'You are offline. Nothing is shown here until you are back online.',
  refusedTitle: 'Your access to this business changed',
  refusedDescription:
    'Your access is being refreshed. Nothing from this business is shown meanwhile.',
  timeUnknown: 'Unknown time',
} as const;
