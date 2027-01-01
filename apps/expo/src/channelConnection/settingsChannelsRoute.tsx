import { ChannelConnectionHost } from './channelConnectionHost';

// Workspace Settings channels page. Synthetic connecting is off because no lifecycle is injected here.
export function SettingsChannelsRoute() {
  return <ChannelConnectionHost />;
}
