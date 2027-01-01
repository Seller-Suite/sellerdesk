import ChannelsRoute from '@/app/(workspace)/channels';
import { SettingsChannelsRoute } from '@/channelConnection/settingsChannelsRoute';

jest.mock('@/lib/authClient', () => ({ authClient: { useSession: jest.fn() } }));
jest.mock('expo-router', () => ({ useFocusEffect: jest.fn() }));

describe('ChannelsRoute', () => {
  it('re-exports the read-only channels host', () => {
    expect(ChannelsRoute).toBe(SettingsChannelsRoute);
  });
});
