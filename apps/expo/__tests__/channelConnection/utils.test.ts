import { ApiError } from '@repo/api-client';

import {
  canManageChannels,
  isAccessRefusal,
  isChannelSessionCoherent,
  resolveCardAvailability,
  resolveChannelConnectionView,
} from '@/channelConnection/utils';

const settled = {
  sessionCoherent: true,
  selectionReady: true,
  hasWorkspace: true,
  canManage: true,
  isWebPlatform: true,
  accessRefused: false,
  accessFailed: false,
};
const session = (overrides: Record<string, unknown> = {}) => ({
  isPending: false,
  isRefetching: false,
  error: undefined,
  data: { user: { id: 'u' }, session: { id: 's', userId: 'u' } },
  ...overrides,
});

describe('isChannelSessionCoherent', () => {
  it('accepts only a settled session that belongs to the signed-in user', () => {
    expect(isChannelSessionCoherent(session())).toBe(true);
    expect(isChannelSessionCoherent(session({ isPending: true }))).toBe(false);
    expect(isChannelSessionCoherent(session({ isRefetching: true }))).toBe(false);
    expect(isChannelSessionCoherent(session({ error: new Error('x') }))).toBe(false);
    expect(isChannelSessionCoherent(session({ data: null }))).toBe(false);
    expect(isChannelSessionCoherent(session({ data: { user: { id: 'u' }, session: null } }))).toBe(
      false
    );
    expect(
      isChannelSessionCoherent(
        session({ data: { user: { id: 'u' }, session: { id: 's', userId: 'other' } } })
      )
    ).toBe(false);
  });
});

describe('resolveChannelConnectionView', () => {
  it('is ready only when everything is settled, allowed, on the web and unrefused', () => {
    expect(resolveChannelConnectionView(settled)).toBe('ready');
  });
  it.each([
    [{ sessionCoherent: false }, 'loading'],
    [{ selectionReady: false }, 'loading'],
    [{ hasWorkspace: false }, 'loading'],
    [{ canManage: false }, 'noAccess'],
    [{ accessRefused: true }, 'noAccess'],
    [{ isWebPlatform: false }, 'unsupportedPlatform'],
    [{ accessFailed: true }, 'accessUnconfirmed'],
  ])('resolves %j to %s', (override, view) => {
    expect(resolveChannelConnectionView({ ...settled, ...override })).toBe(view);
  });
  it('lets a denial win over an unsupported device, so access is never implied', () => {
    expect(
      resolveChannelConnectionView({ ...settled, canManage: false, isWebPlatform: false })
    ).toBe('noAccess');
  });
});

describe('access helpers', () => {
  it('treats only 401, 403 and 404 as a refusal', () => {
    expect(
      [401, 403, 404, 500, 503].map((s) => isAccessRefusal(new ApiError(s, 'x', 'y')))
    ).toEqual([true, true, true, false, false]);
    expect(isAccessRefusal(new Error('network'))).toBe(false);
  });
  it('needs channels.manage, not inbox access', () => {
    expect(canManageChannels(['inbox.read', 'inbox.reply'])).toBe(false);
    expect(canManageChannels(['channels.manage'])).toBe(true);
  });
  it('marks Messenger unsupported and the others not yet available', () => {
    expect(['whatsapp', 'instagram', 'messenger'].map(resolveCardAvailability)).toEqual([
      'notAvailable',
      'notAvailable',
      'unsupported',
    ]);
  });
});
