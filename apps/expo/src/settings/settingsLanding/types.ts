import type { LimitEntitlementKey, Permission, PlanCode } from '@repo/contracts';
import type { IconName } from '@repo/ui';
import type { Href } from 'expo-router';

import type { useWorkspaceWriteCapabilities } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

/** Provided by the eventual integrator from its actual current canonical capability visit. Never fetched here. */
export type SettingsLandingActorProof = Pick<
  ReturnType<typeof useWorkspaceWriteCapabilities>,
  'capability' | 'isCurrent'
>;

/** A notice for a selected workspace whose current membership is not confirmed. */
export type SettingsMembershipNotice =
  { kind: 'checking' | 'offline' | 'unsupported' } | { kind: 'unavailable'; retry: () => void };

/** One link on the settings landing: where it goes and the permission the destination needs (none for the personal account). */
export type SettingsLandingEntry = {
  key: 'business' | 'team' | 'channels' | 'account';
  title: string;
  description: string;
  href: Href;
  icon: IconName;
  permission?: Permission;
};

/** The scope a mounted landing was committed under: whose session, which business, and exactly which destinations were on offer. */
export type LiveSettingsScope = {
  scopeKey: string;
  hrefs: readonly Href[];
};

/** The facts that decide whether one press may navigate; all of them are read at the moment of the press. */
export type SettingsOpenCheck = {
  /** Whether the mounted visit that rendered the pressed row is still mounted and committed. */
  visitLive: boolean;
  /** The scope key of the render that created the pressed callback. */
  pressedScopeKey: string;
  /** The scope the screen is committed under right now, or undefined when nothing settled is on screen. */
  committedScopeKey: string | undefined;
  /** The scope and offered destinations this visit committed, or undefined once it has been torn down. */
  liveScope: LiveSettingsScope | undefined;
  href: Href;
};

/** The facts that identify one landing visit. */
export type SettingsLandingScopeInput = {
  userId: string;
  sessionId: string;
  sessionUserId: string;
  clientGeneration: number;
  focusEpoch: number;
  memberId: string | undefined;
  workspaceId: string | undefined;
  permissions: readonly string[];
};

/** What the landing can be showing, decided only from the session, the selection and the workspace list. */
export type SettingsLandingViewState = 'loading' | 'sessionProblem' | 'noWorkspace' | 'ready';

/** The facts that decide the view state; none of them is private business data. */
export type SettingsLandingStateInput = {
  isPending: boolean;
  isRefetching: boolean;
  hasError: boolean;
  userId: string | undefined;
  sessionId: string | undefined;
  sessionUserId: string | undefined;
  isSelectionReady: boolean;
  hasWorkspace: boolean;
};

/** The entries a caller may see, and how many permission-gated ones were left out. */
export type VisibleSettingsEntries = {
  visible: SettingsLandingEntry[];
  hiddenCount: number;
};

/** One plan price as shown: the billing currency, the formatted monthly price and whether it is still only proposed. */
export type PlanPriceLine = {
  currency: string;
  text: string;
  isProposed: boolean;
};

/** One illustrative catalogue limit, never this business's current entitlement or usage. */
export type PlanLimitLine = {
  key: LimitEntitlementKey;
  title: string;
  text: string;
};

/** A plan from the catalogue prepared for the read-only comparison. */
export type PlanComparisonItem = {
  code: PlanCode;
  name: string;
  prices: PlanPriceLine[];
  limits: PlanLimitLine[];
  /** This static comparison never offers a purchase even if a future catalogue enables one. */
  purchaseEnabled: false;
};
