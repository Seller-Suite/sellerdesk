import type { Permission } from '@repo/contracts';

import { CHANNEL_CONNECTION_PATH, CHANNELS_MANAGE_PERMISSION } from '@/channelConnection/constants';
import { MEMBERS_VIEW_PERMISSION } from '@/workspaceMembers/constants';

import { BUSINESS_SETTINGS_PERMISSION } from '../constants';

import type { SettingsLandingEntry } from './types';

/** Permission that allows the read-only plan comparison. Nothing is read from the server for it; the view shows the shared catalogue only. */
export const PLAN_VIEW_PERMISSION: Permission = 'plan.view';

/** The settings that already exist, in display order. Each destination checks its own permission again; this list only decides what to offer. */
export const SETTINGS_LANDING_ENTRIES: readonly SettingsLandingEntry[] = [
  {
    key: 'business',
    title: 'Business settings',
    description: 'Name, timezone, category, currency and tax details.',
    href: '/business-settings',
    icon: 'shoppingBag',
    permission: BUSINESS_SETTINGS_PERMISSION,
  },
  {
    key: 'team',
    title: 'Team',
    description: 'See who can use this business and what role they have.',
    href: '/members',
    icon: 'users',
    permission: MEMBERS_VIEW_PERMISSION,
  },
  {
    key: 'channels',
    title: 'Channels',
    description: 'Review channel setup readiness and recovery information.',
    href: CHANNEL_CONNECTION_PATH as SettingsLandingEntry['href'],
    icon: 'messageCircle',
    permission: CHANNELS_MANAGE_PERMISSION,
  },
  {
    key: 'account',
    title: 'Account',
    description: 'Your sign-in email and verification.',
    href: '/account-settings',
    icon: 'userRound',
  },
];

/** Visible and spoken copy of the settings landing. The plan copy never offers to change or pay for a plan. */
export const SETTINGS_LANDING_STRINGS = {
  title: 'Settings',
  subtitleFor: (businessName: string) => `Settings for ${businessName}`,
  entriesLabel: 'Settings sections',
  hiddenNotice: 'Some settings are not available for your role in this business.',
  loading: 'Checking your session…',
  sessionProblemTitle: 'Settings are unavailable',
  sessionProblemDescription:
    'We could not confirm who you are signed in as. Sign in again or reload the page.',
  noBusinessTitle: 'No business selected',
  noBusinessDescription:
    'Choose or create a business to see its settings. Your account is still available below.',
  planSectionTitle: 'Plans',
  planInfoOnly:
    'Plan information only. You cannot change or pay for a plan here, and this business’s current plan is not shown.',
  planPricesNotice:
    'Paid prices are not confirmed. Both billing currencies are listed. Limits are catalogue illustrations, not your current entitlements or usage.',
  planLimitsHeading: 'Illustrative catalogue limit',
  proposedBadge: 'Proposed',
  membershipNotice: {
    checking: 'Checking current business membership. Your account is still available below.',
    offline:
      'Connect to the internet to check business membership. Your account is still available below.',
    unsupported:
      'Business membership cannot be confirmed on this device yet. Your account is still available below.',
    unavailable:
      'We could not load current business membership. Check again or open your account below.',
  },
  workspaceUnconfirmedTitle: 'Business settings are unavailable',
  workspaceUnconfirmedDescription:
    'We could not confirm current business membership. Your account is still available below.',
} as const;
