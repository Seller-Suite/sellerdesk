import { ChannelConnectCard } from '@/inbox/channelConnectCard';
import {
  CONNECT_CHANNELS,
  NARROW_CHANNEL_NAME_SIZE,
  NARROW_CONNECT_BUTTON_WIDTH,
  WIDE_CHANNEL_NAME_SIZE,
  WIDE_CONNECT_BUTTON_HEIGHT,
} from '@/inbox/constants';
import { resolveConnectMetrics } from '@/inbox/utils';
import {
  fireEvent,
  isHiddenFromAccessibility,
  render,
  screen,
  within,
} from '@testing-library/react-native';

// The WhatsApp entry of the channel catalogue, so the card gets the real brand mark and motif colour.
const WHATSAPP_CHANNEL = CONNECT_CHANNELS[0];

// Renders one channel card in the wide or narrow layout, with a spy for the Connect press.
async function renderChannelConnectCard(isWide: boolean) {
  const onConnect = jest.fn();
  await render(
    <ChannelConnectCard
      channel={WHATSAPP_CHANNEL}
      isWide={isWide}
      metrics={resolveConnectMetrics(isWide)}
      onConnect={onConnect}
    />
  );
  return { onConnect };
}

describe('ChannelConnectCard', () => {
  it.each([true, false])(
    'shows the channel name and its Connect button (isWide: %s)',
    async (isWide) => {
      await renderChannelConnectCard(isWide);

      expect(screen.getByText('WhatsApp')).toBeOnTheScreen();
      const connectButton = screen.getByRole('button', { name: 'Connect WhatsApp' });
      expect(within(connectButton).getByText('Connect')).toBeOnTheScreen();
    }
  );

  it.each(CONNECT_CHANNELS)('renders $name as a vector', async (channel) => {
    await render(
      <ChannelConnectCard
        channel={channel}
        isWide
        metrics={resolveConnectMetrics(true)}
        onConnect={jest.fn()}
      />
    );
    const mark = screen.getByTestId(`channel-icon-${channel.key}`, { includeHiddenElements: true });
    expect(mark.queryAll((node) => node.type === 'RNSVGSvgView')).toHaveLength(1);
  });

  it('sets the channel name and the Connect button at the wide card sizes', async () => {
    await renderChannelConnectCard(true);

    expect(screen.getByText('WhatsApp')).toHaveStyle(WIDE_CHANNEL_NAME_SIZE);
    expect(screen.getByRole('button', { name: 'Connect WhatsApp' })).toHaveStyle({
      height: WIDE_CONNECT_BUTTON_HEIGHT,
    });
  });

  it('sets the channel name and the Connect pill at the narrow row sizes', async () => {
    await renderChannelConnectCard(false);

    expect(screen.getByText('WhatsApp')).toHaveStyle(NARROW_CHANNEL_NAME_SIZE);
    expect(screen.getByRole('button', { name: 'Connect WhatsApp' })).toHaveStyle({
      width: NARROW_CONNECT_BUTTON_WIDTH,
    });
  });

  it.each([true, false])(
    'hides the brand mark from assistive technology (isWide: %s)',
    async (isWide) => {
      await renderChannelConnectCard(isWide);

      const brandMark = screen.getByTestId('channel-icon-whatsapp', {
        includeHiddenElements: true,
      });
      expect(isHiddenFromAccessibility(brandMark)).toBe(true);
      // The name next to the mark stays visible, so the hidden check is not passing for every element.
      expect(isHiddenFromAccessibility(screen.getByText('WhatsApp'))).toBe(false);
      const { brandMarkSize } = resolveConnectMetrics(isWide);
      expect(brandMark).toHaveStyle({ width: brandMarkSize, height: brandMarkSize });
    }
  );

  it.each([true, false])(
    'passes the channel to onConnect when Connect is pressed (isWide: %s)',
    async (isWide) => {
      const { onConnect } = await renderChannelConnectCard(isWide);

      await fireEvent.press(screen.getByRole('button', { name: 'Connect WhatsApp' }));

      expect(onConnect).toHaveBeenCalledTimes(1);
      expect(onConnect).toHaveBeenCalledWith(WHATSAPP_CHANNEL);
    }
  );
});
