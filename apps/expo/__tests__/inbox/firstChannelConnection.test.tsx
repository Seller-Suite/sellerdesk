import { CONNECT_CHANNELS } from '@/inbox/constants';
import { FirstChannelConnection } from '@/inbox/firstChannelConnection';
import { fireEvent, render, screen } from '@testing-library/react-native';

// Every channel in both layouts, so the press check covers each Connect button on the wide and narrow screens.
const PRESS_CASES = CONNECT_CHANNELS.flatMap((channel) => [
  { layout: 'wide', isWide: true, channel },
  { layout: 'narrow', isWide: false, channel },
]);

// Renders the first-channel content in the wide or narrow layout, with a spy for each Connect press.
async function renderFirstChannelConnection(isWide: boolean) {
  const onConnect = jest.fn();
  await render(<FirstChannelConnection isWide={isWide} onConnect={onConnect} />);
  return { onConnect };
}

describe('FirstChannelConnection', () => {
  it.each([true, false])(
    'introduces the connect step with a heading and a subheading (isWide: %s)',
    async (isWide) => {
      await renderFirstChannelConnection(isWide);

      expect(screen.getByRole('header', { name: 'Connect your first channel' })).toBeOnTheScreen();
      expect(screen.getByText('Bring your customer messages into one inbox.')).toBeOnTheScreen();
    }
  );

  it.each([true, false])(
    'shows exactly three channels in order, each with its own Connect button (isWide: %s)',
    async (isWide) => {
      await renderFirstChannelConnection(isWide);

      const connectButtons = screen.getAllByRole('button');
      expect(connectButtons).toHaveLength(3);
      expect(connectButtons[0]).toHaveAccessibleName('Connect WhatsApp');
      expect(connectButtons[1]).toHaveAccessibleName('Connect Instagram');
      expect(connectButtons[2]).toHaveAccessibleName('Connect Messenger');
      expect(screen.getByText('WhatsApp')).toBeOnTheScreen();
      expect(screen.getByText('Instagram')).toBeOnTheScreen();
      expect(screen.getByText('Messenger')).toBeOnTheScreen();
    }
  );

  it.each(PRESS_CASES)(
    'passes the $channel.key channel to onConnect when its Connect button is pressed ($layout)',
    async ({ isWide, channel }) => {
      const { onConnect } = await renderFirstChannelConnection(isWide);

      await fireEvent.press(screen.getByRole('button', { name: `Connect ${channel.name}` }));

      expect(onConnect).toHaveBeenCalledTimes(1);
      expect(onConnect).toHaveBeenCalledWith(expect.objectContaining({ key: channel.key }));
    }
  );
});
