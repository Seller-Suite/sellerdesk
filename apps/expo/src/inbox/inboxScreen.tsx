import { Text, useScreenSize } from '@repo/ui';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useComingSoon } from '@/shell/hooks/useComingSoon';
import { ShellHeader } from '@/shell/shellHeader';

import { FirstChannelConnection } from './firstChannelConnection';
import { useChannelConnectAction } from './connectAction';
import { FooterWave } from './footerWave';
import { inboxStrings } from './strings';
import type { ConnectChannel } from './types';
import { buildConnectComingSoonMessage } from './utils';

// Unified Inbox in its first-time state: no channel is connected yet, so it invites the person to connect one.
// Tablets keep the mobile masthead while displaying all three cards side by side.
export function InboxScreen() {
  const screenSize = useScreenSize();
  const isWide = screenSize === 'laptop';
  const showCards = screenSize !== 'mobile';
  const { top } = useSafeAreaInsets();
  const showComingSoon = useComingSoon();
  const connectAction = useChannelConnectAction();

  // Tells the person that connecting this channel is not available yet.
  function handleConnect(channel: ConnectChannel) {
    if (connectAction) connectAction(channel);
    else showComingSoon(buildConnectComingSoonMessage(channel.name));
  }

  return (
    <View
      className="min-h-0 flex-1 overflow-hidden bg-background"
      style={isWide ? undefined : { paddingTop: top }}
      testID="inbox-screen"
    >
      <FooterWave isWide={showCards} />
      <ScrollView
        contentContainerClassName={
          isWide ? 'grow px-6 pt-12 pb-6' : 'grow gap-6 px-4 md:px-6 pb-6 pt-6'
        }
        keyboardShouldPersistTaps="handled"
      >
        {isWide ? null : (
          <>
            <ShellHeader hasSidebar={false} />
            <View>
              <Text accessibilityRole="header" variant="display">
                {inboxStrings.screenTitle}
              </Text>
              <Text className="text-muted-foreground" variant="body">
                {inboxStrings.screenSubtitle}
              </Text>
            </View>
          </>
        )}
        <FirstChannelConnection isWide={showCards} onConnect={handleConnect} />
      </ScrollView>
    </View>
  );
}
