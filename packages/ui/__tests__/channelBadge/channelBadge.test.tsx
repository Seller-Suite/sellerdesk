import { render, screen } from '@testing-library/react-native';

import { ChannelBadge } from '../../src/channelBadge';
import {
  CHANNEL_BADGE_FILL_CLASSES,
  CHANNEL_BADGE_SIZE_CLASSES,
} from '../../src/channelBadge/constants';
import type { ChannelBadgeSize, ChannelBadgeType } from '../../src/channelBadge/types';

describe('ChannelBadge', () => {
  it.each<[ChannelBadgeType, string]>([
    ['instagram', 'Instagram'],
    ['whatsapp', 'WhatsApp'],
  ])('is announced by the %s channel name', async (type, channelName) => {
    await render(<ChannelBadge type={type} />);

    expect(screen.getByRole('image', { name: channelName })).toBeOnTheScreen();
  });

  it.each<[ChannelBadgeType, string]>([
    ['instagram', 'bg-channel-instagram'],
    ['whatsapp', 'bg-channel-whatsapp'],
  ])('fills the %s badge with its channel token %s', async (type, fillClass) => {
    await render(<ChannelBadge type={type} />);

    const className = screen.getByRole('image').props.className;
    expect(CHANNEL_BADGE_FILL_CLASSES[type]).toBe(fillClass);
    expect(className).toContain(fillClass);
  });

  it.each<[ChannelBadgeSize]>([['sm'], ['md']])('sizes the %s badge', async (size) => {
    await render(<ChannelBadge size={size} type="whatsapp" />);

    expect(screen.getByRole('image').props.className).toContain(CHANNEL_BADGE_SIZE_CLASSES[size]);
  });

  it('defaults to the sm size', async () => {
    await render(<ChannelBadge type="instagram" />);

    expect(screen.getByRole('image').props.className).toContain(CHANNEL_BADGE_SIZE_CLASSES.sm);
  });

  it('uses the caller accessibilityLabel when one is given', async () => {
    await render(<ChannelBadge accessibilityLabel="Instagram thread" type="instagram" />);

    expect(screen.getByRole('image', { name: 'Instagram thread' })).toBeOnTheScreen();
  });
});
