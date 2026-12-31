import { Icon, ListRow } from '@repo/ui';
import type { Href } from 'expo-router';
import { View } from 'react-native';

import { SETTINGS_LANDING_STRINGS as STRINGS } from './constants';
import type { SettingsLandingEntry } from './types';

type SettingsEntryListProps = {
  entries: readonly SettingsLandingEntry[];
  onOpen: (href: Href) => void;
};

/** Lists the settings the caller may open as buttons; each one only navigates, and the destination checks access again. */
export function SettingsEntryList({ entries, onOpen }: SettingsEntryListProps) {
  return (
    <View accessibilityLabel={STRINGS.entriesLabel} className="gap-2" testID="settings-entries">
      {entries.map((entry) => (
        <ListRow
          key={entry.key}
          leading={<Icon color="primary" icon={entry.icon} size={20} />}
          onPress={() => onOpen(entry.href)}
          subtitle={entry.description}
          testID={`settings-entry-${entry.key}`}
          title={entry.title}
          trailing={<Icon color="mutedForeground" icon="arrowRight" size={16} />}
        />
      ))}
    </View>
  );
}
