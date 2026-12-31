import {
  CHANNEL_STATUS_LABELS,
  CHANNEL_TYPE_LABELS,
  INBOX_CHANNEL_ROSTER_STRINGS,
} from '@/inbox/channelRoster/constants';
import {
  channelChipLabel,
  describeRosterChannel,
  findRosterChannel,
  resolveChannelForApply,
} from '@/inbox/channelRoster/utils';

import { buildRosterChannel } from '../../utils/fakeChannelRoster';

const SHOP_ONE = buildRosterChannel(1, { displayName: 'Asha Boutique' });
const SHOP_TWO = buildRosterChannel(2, {
  type: 'instagram',
  displayName: 'Asha Insta',
  status: 'reauthorization_required',
});
const CHANNELS = [SHOP_ONE, SHOP_TWO];

describe('findRosterChannel', () => {
  it('finds by id in any letter case and never matches a blank or unknown id', () => {
    expect(findRosterChannel(CHANNELS, SHOP_TWO.id)).toBe(SHOP_TWO);
    expect(findRosterChannel(CHANNELS, SHOP_TWO.id.toUpperCase())).toBe(SHOP_TWO);
    expect(findRosterChannel(CHANNELS, undefined)).toBeUndefined();
    expect(findRosterChannel(CHANNELS, '')).toBeUndefined();
    expect(findRosterChannel(CHANNELS, '00000000-0000-4000-8000-000000009999')).toBeUndefined();
    expect(findRosterChannel([], SHOP_ONE.id)).toBeUndefined();
  });
});

describe('describeRosterChannel and channelChipLabel', () => {
  it('names the channel, its type and its state, and keeps the chip generic for an unknown id', () => {
    expect(describeRosterChannel(SHOP_TWO)).toBe('Asha Insta, Instagram, Reconnect needed');
    expect(channelChipLabel(CHANNELS, SHOP_ONE.id)).toBe('Channel Asha Boutique');
    expect(channelChipLabel([], SHOP_ONE.id)).toBe(INBOX_CHANNEL_ROSTER_STRINGS.chipUnknown);
  });

  it('has a plain label for every channel type and state', () => {
    expect(Object.keys(CHANNEL_TYPE_LABELS).sort()).toEqual(['instagram', 'whatsapp']);
    expect(Object.keys(CHANNEL_STATUS_LABELS).sort()).toEqual([
      'connected',
      'connecting',
      'disconnected',
      'error',
      'reauthorization_required',
    ]);
  });
});

describe('resolveChannelForApply', () => {
  const ready = { status: 'ready' as const, channels: CHANNELS };

  it('accepts no choice and a channel the current roster contains, in the roster spelling', () => {
    expect(resolveChannelForApply({ draft: undefined, applied: SHOP_ONE.id, ...ready })).toEqual({
      ok: true,
      channelId: undefined,
    });
    expect(
      resolveChannelForApply({ draft: SHOP_TWO.id.toUpperCase(), applied: undefined, ...ready })
    ).toEqual({ ok: true, channelId: SHOP_TWO.id });
  });

  it('refuses a channel the current roster does not contain, including any choice against an empty roster', () => {
    expect(
      resolveChannelForApply({
        draft: '00000000-0000-4000-8000-000000009999',
        applied: undefined,
        ...ready,
      })
    ).toEqual({ ok: false });
    expect(
      resolveChannelForApply({
        draft: SHOP_ONE.id,
        applied: undefined,
        status: 'empty',
        channels: [],
      })
    ).toEqual({ ok: false });
    expect(
      resolveChannelForApply({
        draft: undefined,
        applied: SHOP_ONE.id,
        status: 'empty',
        channels: [],
      })
    ).toEqual({ ok: true, channelId: undefined });
  });

  it.each(['idle', 'loading', 'error'] as const)(
    'carries the applied channel through unchanged while the roster is %s',
    (status) => {
      expect(
        resolveChannelForApply({
          draft: SHOP_TWO.id,
          applied: SHOP_ONE.id,
          status,
          channels: [],
        })
      ).toEqual({ ok: true, channelId: SHOP_ONE.id });
      expect(
        resolveChannelForApply({ draft: undefined, applied: undefined, status, channels: [] })
      ).toEqual({ ok: true, channelId: undefined });
    }
  );
});
