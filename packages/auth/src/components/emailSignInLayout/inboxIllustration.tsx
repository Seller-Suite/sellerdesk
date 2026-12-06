import { Box, Icon, Text, useResolvedThemeMode, useThemeColor } from '@repo/ui';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { FUTURE_CHANNEL_ICONS, FUTURE_CHANNELS, PREVIEW_CONVERSATIONS } from './constants';

/** Renders the desktop artwork as a static illustration with no interactive or live inbox data. */
export function InboxIllustration() {
  const mode = useResolvedThemeMode();
  const connectorStroke = useThemeColor('primary');

  return (
    <Box aria-hidden className="w-full items-center">
      <Box className="flex-row gap-7">
        <ChannelMark channel="whatsapp" />
        <ChannelMark channel="instagram" />
        <ChannelMark channel="messenger" />
      </Box>
      <Svg width={160} height={38} viewBox="0 0 160 38">
        <Path
          d="M1 0v10q0 10 12 10h134q12 0 12-10V0M80 20v13m-5-5 5 5 5-5"
          fill="none"
          stroke={connectorStroke}
          strokeWidth="1"
        />
      </Svg>
      <Box className="w-76 overflow-hidden rounded-md border border-input bg-card">
        <Box className="flex-row items-center gap-3 rounded-md bg-muted px-4 py-2">
          <Box className="h-6 w-7 items-center justify-center rounded-sm bg-accent">
            <Icon icon="mail" size={16} />
          </Box>
          <Text variant="body" className="flex-1 text-foreground">
            Unified Inbox
          </Text>
          <Text
            variant="label"
            className="min-w-8.5 rounded-full bg-accent px-2 py-0.5 text-center text-primary"
          >
            24
          </Text>
        </Box>
        <Box className="border-t border-border" />
        <Box className="gap-4 px-7 pb-5 pt-4">
          {PREVIEW_CONVERSATIONS.map(({ name, initials, message, time, unread }) => (
            <Box key={name} className="flex-row items-center gap-3">
              {unread ? <Box className="absolute -left-4 size-2 rounded-full bg-primary" /> : null}
              <Box className="size-8 items-center justify-center rounded-full bg-accent">
                <Text variant="caption" className="text-foreground">
                  {initials}
                </Text>
              </Box>
              <Box className="flex-1">
                <Box className="flex-row items-center justify-between">
                  <Text variant="label" className="text-foreground">
                    {name}
                  </Text>
                  <Text variant="caption" className="text-foreground">
                    {time}
                  </Text>
                </Box>
                <Text variant="caption" numberOfLines={1} className="text-foreground">
                  {message}
                </Text>
              </Box>
            </Box>
          ))}
          <Box className="mt-1 h-8 flex-row items-center gap-2 rounded-full border border-input bg-muted px-3">
            <Icon icon="shoppingCart" size={16} />
            <Text variant="caption" className="flex-1 text-foreground">
              Create order
            </Text>
            <Icon icon="arrowRight" size={16} />
          </Box>
        </Box>
      </Box>
      {mode === 'dark' ? (
        <Box className="mt-5 w-full flex-row items-center justify-between rounded-sm border border-border bg-card px-3 py-2.5">
          <Text variant="caption" className="text-foreground">
            Future channels
          </Text>
          {FUTURE_CHANNELS.map((channel) => (
            <Box key={channel} className="flex-row items-center gap-1">
              <Icon icon={FUTURE_CHANNEL_ICONS[channel]} size={16} />
              <Text variant="caption" className="text-foreground">
                {channel}
              </Text>
            </Box>
          ))}
        </Box>
      ) : null}
    </Box>
  );
}

type ChannelMarkProps = { channel: 'whatsapp' | 'instagram' | 'messenger' };

/** Draws the channel marks inside the tiles at the top of the artwork. */
function ChannelMark({ channel }: ChannelMarkProps) {
  return (
    <Box className="size-13 items-center justify-center rounded-md border border-border bg-card">
      <Svg width={31} height={31} viewBox="0 0 28 28">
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
