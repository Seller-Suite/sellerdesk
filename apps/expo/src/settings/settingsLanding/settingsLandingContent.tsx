import type { WorkspaceListItem } from '@repo/contracts';
import { Banner, Button, EmptyState, Screen, Text } from '@repo/ui';
import type { Href } from 'expo-router';
import { View } from 'react-native';

import { SETTINGS_LANDING_STRINGS as STRINGS } from './constants';
import { useGuardedSettingsOpen } from './hooks';
import { PlanComparison } from './planComparison';
import { SettingsEntryList } from './settingsEntryList';
import type { SettingsMembershipNotice } from './types';
import {
  canViewPlanComparison,
  listPersonalSettingsEntries,
  listVisibleSettingsEntries,
} from './utils';

type SettingsLandingContentProps = {
  /** The scope this visit belongs to; the parent remounts the content under a new key when it changes. */
  scopeKey: string;
  /** The selected business, or undefined when none is selected and only the personal account is offered. */
  workspace: WorkspaceListItem | undefined;
  /** A business is selected, but no current member proof was supplied. Its name and links stay hidden. */
  workspaceUnconfirmed: boolean;
  membershipNotice?: SettingsMembershipNotice;
  isDestinationCurrent: (href: Href) => boolean;
  getCommittedScopeKey: () => string | undefined;
  navigate: (href: Href) => void;
};

/** One settled visit of the landing: the offered sections for the business (or the account alone), the notice and the plan comparison. */
export function SettingsLandingContent({
  scopeKey,
  workspace,
  workspaceUnconfirmed,
  membershipNotice,
  isDestinationCurrent,
  getCommittedScopeKey,
  navigate,
}: SettingsLandingContentProps) {
  const { visible, hiddenCount } = workspace
    ? listVisibleSettingsEntries(workspace.permissions)
    : { visible: listPersonalSettingsEntries(), hiddenCount: 0 };
  const openSettingsDestination = useGuardedSettingsOpen(
    scopeKey,
    visible,
    getCommittedScopeKey,
    navigate,
    isDestinationCurrent
  );

  if (!workspace) {
    return (
      <Screen contentContainerClassName="p-4 lg:p-6">
        <View className="w-full max-w-3xl gap-6 self-center">
          <EmptyState
            description={
              workspaceUnconfirmed
                ? membershipNotice
                  ? STRINGS.membershipNotice[membershipNotice.kind]
                  : STRINGS.workspaceUnconfirmedDescription
                : STRINGS.noBusinessDescription
            }
            icon="settings"
            title={
              workspaceUnconfirmed ? STRINGS.workspaceUnconfirmedTitle : STRINGS.noBusinessTitle
            }
          />
          {workspaceUnconfirmed && membershipNotice?.kind === 'unavailable' && (
            <Button
              label="Check membership again"
              variant="secondary"
              onPress={membershipNotice.retry}
            />
          )}
          <SettingsEntryList entries={visible} onOpen={openSettingsDestination} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen contentContainerClassName="p-4 lg:p-6">
      <View className="w-full max-w-3xl gap-6 self-center">
        <View className="gap-1">
          <Text accessibilityRole="header" variant="heading">
            {STRINGS.title}
          </Text>
          <Text className="text-muted-foreground" variant="body">
            {STRINGS.subtitleFor(workspace.name)}
          </Text>
        </View>
        <SettingsEntryList entries={visible} onOpen={openSettingsDestination} />
        {hiddenCount > 0 ? <Banner icon="info">{STRINGS.hiddenNotice}</Banner> : null}
        {canViewPlanComparison(workspace.permissions) ? <PlanComparison /> : null}
      </View>
    </Screen>
  );
}
