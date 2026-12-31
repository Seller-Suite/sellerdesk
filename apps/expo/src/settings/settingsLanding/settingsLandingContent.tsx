import type { WorkspaceListItem } from '@repo/contracts';
import { Banner, EmptyState, Screen, Text } from '@repo/ui';
import type { Href } from 'expo-router';
import { View } from 'react-native';

import { SETTINGS_LANDING_STRINGS as STRINGS } from './constants';
import { useGuardedSettingsOpen } from './hooks';
import { PlanComparison } from './planComparison';
import { SettingsEntryList } from './settingsEntryList';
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
  isDestinationCurrent: (href: Href) => boolean;
  getCommittedScopeKey: () => string | undefined;
  navigate: (href: Href) => void;
};

/** One settled visit of the landing: the offered sections for the business (or the account alone), the notice and the plan comparison. */
export function SettingsLandingContent({
  scopeKey,
  workspace,
  workspaceUnconfirmed,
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
                ? STRINGS.workspaceUnconfirmedDescription
                : STRINGS.noBusinessDescription
            }
            icon="settings"
            title={
              workspaceUnconfirmed ? STRINGS.workspaceUnconfirmedTitle : STRINGS.noBusinessTitle
            }
          />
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
