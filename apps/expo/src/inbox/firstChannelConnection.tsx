import { Text } from '@repo/ui';
import { View } from 'react-native';

import { ChannelConnectCard } from './channelConnectCard';
import { CONNECT_CHANNELS } from './constants';
import { inboxStrings } from './strings';
import type { ConnectChannel } from './types';
import { resolveConnectMetrics } from './utils';

export type FirstChannelConnectionProps = {
  isWide: boolean;
  onConnect: (channel: ConnectChannel) => void;
};

// First-time inbox content: the introduction and one card per channel, in a row on wide screens and stacked rows on narrow ones.
export function FirstChannelConnection({ isWide, onConnect }: FirstChannelConnectionProps) {
  const metrics = resolveConnectMetrics(isWide);

  return (
    <View className={isWide ? 'gap-12' : 'gap-8'} testID="first-channel-connection">
      <View className="gap-2">
        <Text accessibilityRole="header" style={metrics.heading} variant="heading">
          {inboxStrings.connectHeading}
        </Text>
        <Text className="text-muted-foreground" style={metrics.subheading} variant="body">
          {inboxStrings.connectSubheading}
        </Text>
      </View>
      <View className={isWide ? 'flex-row items-start gap-6' : 'gap-4'}>
        {CONNECT_CHANNELS.map((channel) => (
          <ChannelConnectCard
            channel={channel}
            isWide={isWide}
            key={channel.key}
            metrics={metrics}
            onConnect={onConnect}
          />
        ))}
      </View>
    </View>
  );
}
