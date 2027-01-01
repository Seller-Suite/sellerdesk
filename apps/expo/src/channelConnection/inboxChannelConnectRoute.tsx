import { useRouter } from 'expo-router';
import { useCallback } from 'react';

import { InboxHome } from '@/inbox/inboxHome';
import { ChannelConnectActionProvider } from '@/inbox/connectAction';

import { CHANNEL_CONNECTION_PATH } from './constants';

// Inbox route that sends a first-channel Connect press to the channel-connection page instead of a coming-soon message.
export function InboxChannelConnectRoute() {
  const router = useRouter();
  // Opens the channel-connection page; it shows the truthful state and starts no connection itself.
  const openChannelConnection = useCallback(() => {
    router.push(CHANNEL_CONNECTION_PATH as never);
  }, [router]);
  return (
    <ChannelConnectActionProvider action={openChannelConnection}>
      <InboxHome />
    </ChannelConnectActionProvider>
  );
}
