import {
  BILLING_CURRENCIES,
  DEFAULT_PLAN_CODE,
  ENFORCED_LIMIT_KEYS,
  PLAN_CATALOGUE,
  PLAN_CODES_IN_ORDER,
  workspaceWriteCapabilitiesSchema,
  type Permission,
  type WorkspaceListItem,
  type WorkspaceWriteCapabilities,
} from '@repo/contracts';

import { PLAN_FEATURE_ROWS } from '@/workspaces/planPicker/constants';
import { formatPlanPrice, getPlanLimitPhrase } from '@/workspaces/planPicker/utils';

import { PLAN_VIEW_PERMISSION, SETTINGS_LANDING_ENTRIES } from './constants';
import type {
  PlanComparisonItem,
  SettingsLandingActorProof,
  SettingsLandingScopeInput,
  SettingsLandingStateInput,
  SettingsOpenCheck,
  SettingsLandingViewState,
  VisibleSettingsEntries,
} from './types';

/** Reports whether an identifier is present and not just whitespace. */
export function isNonBlank(value: string | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Decides what the landing shows from the session and the selection alone. Anything not settled is loading;
 * an error or a session that does not belong to its own user fails closed with no links; no business is its own state.
 */
export function resolveSettingsLandingState(
  input: SettingsLandingStateInput
): SettingsLandingViewState {
  if (input.isPending || input.isRefetching || !input.isSelectionReady) return 'loading';
  const isCoherent =
    isNonBlank(input.userId) && isNonBlank(input.sessionId) && input.sessionUserId === input.userId;
  if (input.hasError || !isCoherent) return 'sessionProblem';
  return input.hasWorkspace ? 'ready' : 'noWorkspace';
}

/**
 * The canonical capability snapshot must belong to the current selected workspace and exact grants.
 * The original object is returned so the canonical visit controller can recheck it before navigation.
 */
export function matchingSettingsMember(
  workspace: WorkspaceListItem | undefined,
  actorProof: SettingsLandingActorProof | undefined
): WorkspaceWriteCapabilities | null {
  const candidate = actorProof?.capability;
  const validated = workspaceWriteCapabilitiesSchema.safeParse(candidate);
  if (!workspace || !validated.success || !candidate || typeof actorProof?.isCurrent !== 'function')
    return null;
  return validated.data.workspaceId === workspace.id &&
    validated.data.permissions.slice().sort().join(',') ===
      workspace.permissions.slice().sort().join(',')
    ? candidate
    : null;
}

/** Lists the entries the permissions allow, keeping the display order, and counts the gated ones that were left out. */
export function listVisibleSettingsEntries(
  permissions: readonly Permission[]
): VisibleSettingsEntries {
  const visible = SETTINGS_LANDING_ENTRIES.filter(
    (entry) => entry.permission === undefined || permissions.includes(entry.permission)
  );
  return { visible, hiddenCount: SETTINGS_LANDING_ENTRIES.length - visible.length };
}

/** Lists the entries for a caller with no business selected: only the personal ones that need no permission. */
export function listPersonalSettingsEntries() {
  return SETTINGS_LANDING_ENTRIES.filter((entry) => entry.permission === undefined);
}

/** Reports whether the permissions allow the read-only plan comparison. */
export function canViewPlanComparison(permissions: readonly Permission[]): boolean {
  return permissions.includes(PLAN_VIEW_PERMISSION);
}

/**
 * Prepares the catalogue plans, in display order, for the comparison: each plan's price in every billing currency and
 * its enforced limits. It reads only the shared catalogue; nothing is sent and no current plan or usage is implied.
 */
export function buildPlanComparison(): PlanComparisonItem[] {
  return PLAN_CODES_IN_ORDER.map((code) => {
    const plan = PLAN_CATALOGUE[code];
    return {
      code,
      name: plan.name,
      prices: BILLING_CURRENCIES.map((currency) => ({
        currency,
        // The paid catalogue numbers are explicitly dummy/provisional until the pricing decision.
        text:
          code === DEFAULT_PLAN_CODE && plan.prices[currency] === 0
            ? formatPlanPrice(0, currency)
            : 'Not confirmed',
        isProposed: plan.proposedPrice || code !== DEFAULT_PLAN_CODE || plan.prices[currency] !== 0,
      })),
      purchaseEnabled: false as const,
      limits: ENFORCED_LIMIT_KEYS.flatMap((key) => {
        const text = getPlanLimitPhrase(plan.limits, key);
        const title = PLAN_FEATURE_ROWS.find((row) => row.key === key)?.title;
        return text && title ? [{ key, title, text }] : [];
      }),
    };
  });
}

/** Builds the key of one landing scope: user, session, business and sorted permissions. A different key is a different visit. */
export function buildSettingsLandingScopeKey(input: SettingsLandingScopeInput): string {
  return JSON.stringify([
    input.userId,
    input.sessionId,
    input.sessionUserId,
    input.clientGeneration,
    input.focusEpoch,
    input.memberId ?? null,
    input.workspaceId ?? null,
    [...input.permissions].sort(),
  ]);
}

/**
 * Decides whether a press may navigate. Every fact must hold at the moment of the press: the visit that made the
 * callback is still mounted, the screen is committed under the same scope, and the destination is still on offer.
 */
export function isSettingsOpenAllowed(check: SettingsOpenCheck): boolean {
  return (
    check.visitLive &&
    check.committedScopeKey === check.pressedScopeKey &&
    check.liveScope?.scopeKey === check.pressedScopeKey &&
    check.liveScope.hrefs.includes(check.href)
  );
}
