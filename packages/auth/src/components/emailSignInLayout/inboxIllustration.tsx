import { Box, Icon, Text, useThemeColor } from '@repo/ui';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { HEADING_FONT_STYLE } from '../../screens/constants';
import { REVEAL_DELAYS_MS } from '../entranceReveal/constants';
import { EntranceReveal } from '../entranceReveal/entranceReveal';

import {
  CONNECTOR_PATH,
  CONNECTOR_SIZE,
  CONNECTOR_VIEWBOX,
  PREVIEW_CONVERSATIONS,
} from './constants';

/** Renders the desktop artwork as a static illustration with no interactive or live inbox data. */
export function InboxIllustration() {
  const connectorStroke = useThemeColor('primary');

  return (
    <Box aria-hidden className="w-full items-center">
      <EntranceReveal delayMs={REVEAL_DELAYS_MS.illustration}>
        <Box className="items-center">
          <Box className="flex-row gap-10.5">
            <ChannelMark channel="whatsapp" />
            <ChannelMark channel="instagram" />
            <ChannelMark channel="messenger" />
          </Box>
          <Svg
            width={CONNECTOR_SIZE.width}
            height={CONNECTOR_SIZE.height}
            viewBox={CONNECTOR_VIEWBOX}
          >
            <Path
              d={CONNECTOR_PATH}
              fill="none"
              stroke={connectorStroke}
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Box>
      </EntranceReveal>
      <EntranceReveal delayMs={REVEAL_DELAYS_MS.illustrationCard}>
        <Box className="w-114 overflow-hidden rounded-lg border border-input bg-card">
          <Box className="flex-row items-center gap-4 rounded-lg bg-muted px-7 py-3.5">
            <Box className="h-9 w-11 items-center justify-center rounded-sm bg-accent">
              <Icon icon="mail" size={24} />
            </Box>
            <Text variant="heading" className="flex-1 text-foreground" style={HEADING_FONT_STYLE}>
              Unified Inbox
            </Text>
            <Text
              variant="title"
              className="min-w-12 rounded-full bg-accent px-3 py-1 text-center text-primary"
            >
              24
            </Text>
          </Box>
          <Box className="border-t border-border" />
          <Box className="gap-6 px-11 pb-6 pt-3.5">
            {PREVIEW_CONVERSATIONS.map(({ name, initials, message, time, unread }) => (
              <Box key={name} className="flex-row items-center gap-4">
                {unread ? (
                  <Box className="absolute -left-7 size-3.5 rounded-full bg-primary" />
                ) : null}
                <Box className="size-12 items-center justify-center rounded-full bg-accent">
                  <Text variant="label" className="text-foreground">
                    {initials}
                  </Text>
                </Box>
                <Box className="flex-1">
                  <Box className="flex-row items-center justify-between">
                    <Text variant="title" className="text-foreground">
                      {name}
                    </Text>
                    <Text variant="bodyCompact" className="text-foreground">
                      {time}
                    </Text>
                  </Box>
                  <Text variant="bodyCompact" numberOfLines={1} className="text-foreground">
                    {message}
                  </Text>
                </Box>
              </Box>
            ))}
            <Box className="mt-2 h-12 flex-row items-center gap-4 rounded-full border border-input bg-muted px-5">
              <Icon icon="shoppingCart" size={24} />
              <Text variant="title" className="flex-1 text-foreground">
                Create order
              </Text>
              <Icon icon="arrowRight" size={24} />
            </Box>
          </Box>
        </Box>
      </EntranceReveal>
    </Box>
  );
}

type ChannelMarkProps = { channel: 'whatsapp' | 'instagram' | 'messenger' };

/** Draws the channel marks inside the tiles at the top of the artwork. */
function ChannelMark({ channel }: ChannelMarkProps) {
  return (
    <Box className="size-19 items-center justify-center rounded-lg border border-border bg-card">
      <Svg width={46} height={46} viewBox="0 0 28 28">
        {channel === 'whatsapp' ? (
          <>
            <Circle cx={14} cy={13.5} r={12} fill="#58c963" />
            <Path
              d="M6 25l1.8-6M10 7c-1 0-2 2-1.2 4 1.7 4 4.7 6.6 8 7.6 2 .6 3.4-.6 3.4-2l-3.6-2-1.6 1c-2-1-3.1-2.2-4-4l1-1.2L10 7Z"
              fill="white"
              stroke="white"
              strokeWidth="0.6"
            />
          </>
        ) : channel === 'instagram' ? (
          <>
            <Defs>
              <LinearGradient id="authInstagram" x1="0" y1="1" x2="1" y2="0">
                <Stop offset="0" stopColor="#ffc844" />
                <Stop offset="0.55" stopColor="#df2778" />
                <Stop offset="1" stopColor="#633beb" />
              </LinearGradient>
            </Defs>
            <Rect x={1} y={1} width={26} height={26} rx={7} fill="url(#authInstagram)" />
            <Rect
              x={6}
              y={6}
              width={16}
              height={16}
              rx={5}
              fill="none"
              stroke="white"
              strokeWidth="1.6"
            />
            <Circle cx={14} cy={14} r={3.7} fill="none" stroke="white" strokeWidth="1.6" />
            <Circle cx={18.8} cy={9.1} r={1} fill="white" />
          </>
        ) : (
          <>
            <Path d="M14 1a13 13 0 0 0-9.7 22v4l4.2-2.1A13 13 0 1 0 14 1Z" fill="#1687f7" />
            <Path d="m5.5 17.4 7.1-7.5 3.8 3.2 6.2-3.2-7.1 7.5-3.8-3.2Z" fill="white" />
          </>
        )}
      </Svg>
    </Box>
  );
}
