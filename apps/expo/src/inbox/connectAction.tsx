import { createContext, useContext, type PropsWithChildren } from 'react';

import type { ConnectChannel } from './types';

// What pressing Connect on a first-channel card does. Without a provider the screen keeps its coming-soon message.
export type ChannelConnectAction = (channel: ConnectChannel) => void;

const ChannelConnectActionContext = createContext<ChannelConnectAction | null>(null);

// Lets a feature host replace the Connect press of the first-channel screen without touching the Inbox read screen.
export function ChannelConnectActionProvider({
  action,
  children,
}: PropsWithChildren<{ action: ChannelConnectAction }>) {
  return (
    <ChannelConnectActionContext.Provider value={action}>
      {children}
    </ChannelConnectActionContext.Provider>
  );
}

// The host-supplied Connect action, or null when none is mounted and the coming-soon message applies.
export function useChannelConnectAction(): ChannelConnectAction | null {
  return useContext(ChannelConnectActionContext);
}
