import { Box, Card, Text } from '@repo/ui';
import { View } from 'react-native';

import { CONNECT_CHANNELS } from '@/inbox/constants';
import type { ConnectChannel } from '@/inbox/types';

import { channelConnectionStrings } from './strings';
import { resolveCardAvailability } from './utils';

// One channel row or card: the brand mark, the name and the truthful state of connecting. It offers no Connect button,
// because no connection can be started from here yet.
function ChannelStatusCard({
  channelKey,
  name,
  BrandIcon,
  isWide,
}: {
  channelKey: string;
  name: string;
  BrandIcon: ConnectChannel['BrandIcon'];
  isWide: boolean;
}) {
  const availability = resolveCardAvailability(channelKey);
  const status =
    availability === 'unsupported'
      ? channelConnectionStrings.unsupported
      : channelConnectionStrings.notAvailable;
  return (
    <Card
      className={isWide ? 'min-w-0 flex-1 gap-3 p-4' : 'flex-row items-center gap-3 p-3'}
      testID={`channel-status-${channelKey}`}
    >
      <Box
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: 40, height: 40 }}
      >
        <BrandIcon size={40} />
      </Box>
      <View className="min-w-0 flex-1 gap-1">
        <Text numberOfLines={1} variant="title">
          {name}
        </Text>
        <Text accessibilityLiveRegion="polite" className="text-muted-foreground" variant="body">
          {status}
        </Text>
      </View>
    </Card>
  );
}

// The three designed channels: side by side on wide screens and stacked rows on narrow ones.
export function ChannelStatusCards({ isWide }: { isWide: boolean }) {
  return (
    <View
      className={isWide ? 'flex-row items-stretch gap-4' : 'gap-3'}
      testID="channel-status-cards"
    >
      {CONNECT_CHANNELS.map((channel) => (
        <ChannelStatusCard
          BrandIcon={channel.BrandIcon}
          channelKey={channel.key}
          isWide={isWide}
          key={channel.key}
          name={channel.name}
        />
      ))}
    </View>
  );
}
