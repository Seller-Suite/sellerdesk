import { Box, Card, Text, useThemeColor } from '@repo/ui';

import { ConnectButton } from './connectButton';
import {
  NARROW_CHANNEL_NAME_SIZE,
  NARROW_ROW_STYLE,
  WIDE_CARD_STYLE,
  WIDE_CHANNEL_NAME_SIZE,
} from './constants';
import { CornerMotif } from './cornerMotif';
import type { ConnectChannel, ConnectLayoutMetrics } from './types';
import { buildConnectAccessibilityLabel } from './utils';

export type ChannelConnectCardProps = {
  channel: ConnectChannel;
  isWide: boolean;
  metrics: ConnectLayoutMetrics;
  onConnect: (channel: ConnectChannel) => void;
};

// One channel on the first-channel screen: a card on wide screens (mark, name, then a full-width button) or a row on narrow ones.
export function ChannelConnectCard({
  channel,
  isWide,
  metrics,
  onConnect,
}: ChannelConnectCardProps) {
  const { brandMarkSize } = metrics;
  const tokenColor = useThemeColor(channel.motifToken ?? 'foreground');
  const motifColor = channel.motifToken ? tokenColor : (channel.motifColor ?? tokenColor);
  const brandMark = (
    <Box
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={`channel-icon-${channel.key}`}
      style={{ width: brandMarkSize, height: brandMarkSize }}
    >
      <channel.BrandIcon size={brandMarkSize} />
    </Box>
  );
  const connectButton = (
    <ConnectButton
      accessibilityLabel={buildConnectAccessibilityLabel(channel.name)}
      isWide={isWide}
      onPress={() => onConnect(channel)}
    />
  );

  if (isWide) {
    return (
      <Card className="min-w-0 flex-1 overflow-hidden" style={WIDE_CARD_STYLE}>
        <CornerMotif color={motifColor} isWide />
        {brandMark}
        <Text className="flex-1" numberOfLines={1} style={WIDE_CHANNEL_NAME_SIZE} variant="title">
          {channel.name}
        </Text>
        {connectButton}
      </Card>
    );
  }

  return (
    <Card className="flex-row items-center overflow-hidden" style={NARROW_ROW_STYLE}>
      <CornerMotif color={motifColor} isWide={false} />
      {brandMark}
      <Text
        className="min-w-0 flex-1"
        numberOfLines={1}
        style={NARROW_CHANNEL_NAME_SIZE}
        variant="title"
      >
        {channel.name}
      </Text>
      {connectButton}
    </Card>
  );
}
