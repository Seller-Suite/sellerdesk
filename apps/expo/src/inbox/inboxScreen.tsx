import { Text, useIsWideLayout } from '@repo/ui';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useComingSoon } from '@/shell/hooks/useComingSoon';
import { ShellHeader } from '@/shell/shellHeader';

import { FirstChannelConnection } from './firstChannelConnection';
import { FooterWave } from './footerWave';
import { inboxStrings } from './strings';
import type { ConnectChannel } from './types';
import { buildConnectComingSoonMessage } from './utils';

// Unified Inbox in its first-time state: no channel is connected yet, so it invites the person to connect one.
// Wide screens sit under the global header; narrow ones draw their own masthead and heading, as in Figma.
export function InboxScreen() {
  const isWide = useIsWideLayout();
  const { top } = useSafeAreaInsets();
  const showComingSoon = useComingSoon();

  // Tells the person that connecting this channel is not available yet.
  function handleConnect(channel: ConnectChannel) {
    showComingSoon(buildConnectComingSoonMessage(channel.name));
  }

  return (
    <View
      className="min-h-0 flex-1 overflow-hidden bg-background"
      style={isWide ? undefined : { paddingTop: top }}
      testID="inbox-screen"
    >
      <FooterWave isWide={isWide} />
      <ScrollView
        contentContainerClassName={isWide ? 'grow px-12 pb-12 pt-24' : 'grow gap-6 px-4 pb-6 pt-6'}
        keyboardShouldPersistTaps="handled"
      >
        {isWide ? null : (
          <>
            <ShellHeader isCompact />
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
        <FirstChannelConnection isWide={isWide} onConnect={handleConnect} />
      </ScrollView>
    </View>
  );
}
