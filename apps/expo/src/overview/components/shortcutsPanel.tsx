import type { Href } from 'expo-router';
import { Box, Button, Card, Text } from '@repo/ui';

import { OVERVIEW_STRINGS } from '../constants';
import type { OverviewDestination } from '../types';

type ShortcutsPanelProps = {
  destinations: readonly OverviewDestination[];
  onNavigate: (href: Href) => void;
};

/** Lists the existing screens this member may open, each with one button; with none permitted it says so instead of showing dead links. */
export function ShortcutsPanel({ destinations, onNavigate }: ShortcutsPanelProps) {
  return (
    <Card testID="overview-shortcuts">
      <Text accessibilityRole="header" variant="heading">
        {OVERVIEW_STRINGS.shortcutsHeading}
      </Text>
      {destinations.length === 0 ? (
        <Text className="text-muted-foreground" variant="bodyCompact">
          {OVERVIEW_STRINGS.shortcutsEmpty}
        </Text>
      ) : (
        <>
          <Text className="text-muted-foreground" variant="bodyCompact">
            {OVERVIEW_STRINGS.shortcutsQueueNotice}
          </Text>
          {destinations.map((destination) => (
            <Box className="flex-row items-center justify-between gap-3" key={destination.key}>
              <Box className="min-w-0 flex-1">
                <Text variant="label">{destination.label}</Text>
                <Text className="text-muted-foreground" variant="caption">
                  {destination.description}
                </Text>
              </Box>
              <Button
                accessibilityLabel={`${OVERVIEW_STRINGS.open} ${destination.label}`}
                label={OVERVIEW_STRINGS.open}
                onPress={() => onNavigate(destination.href)}
                size="sm"
                variant="secondary"
              />
            </Box>
          ))}
        </>
      )}
    </Card>
  );
}
