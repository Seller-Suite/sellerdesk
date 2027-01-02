import { ApiError } from '@repo/api-client';
import type { Permission } from '@repo/contracts';

import {
  ACCESS_REFUSAL_STATUSES,
  CHANNELS_MANAGE_PERMISSION,
  UNSUPPORTED_CHANNEL_KEY,
} from './constants';
import type { ChannelCardAvailability, ChannelConnectionView, ChannelSessionState } from './types';

// True only for a settled, coherent session: not loading or refreshing, no error, and a session of the signed-in user.
export function isChannelSessionCoherent(session: ChannelSessionState): boolean {
  return Boolean(
    !session.isPending &&
    !session.isRefetching &&
    !session.error &&
    session.data?.user.id &&
    session.data.session?.id &&
    session.data.session.userId === session.data.user.id
  );
}

// True when a failed access read means the member no longer has access, as opposed to a brief outage.
export function isAccessRefusal(error: unknown): boolean {
  return error instanceof ApiError && ACCESS_REFUSAL_STATUSES.includes(error.status);
}

// True when the permission list allows managing channels; the server decides again on every request.
export function canManageChannels(permissions: readonly Permission[]): boolean {
  return permissions.includes(CHANNELS_MANAGE_PERMISSION);
}

// Whether connecting is unsupported for this channel card, or merely not available yet.
export function resolveCardAvailability(channelKey: string): ChannelCardAvailability {
  return channelKey === UNSUPPORTED_CHANNEL_KEY ? 'unsupported' : 'notAvailable';
}

// Picks the one truthful view for the visit from what is settled now; nothing private is shown before `ready`.
export function resolveChannelConnectionView(input: {
  sessionCoherent: boolean;
  selectionReady: boolean;
  hasWorkspace: boolean;
  canManage: boolean;
  isWebPlatform: boolean;
  hasNativeReadConnection?: boolean;
  accessRefused: boolean;
  accessFailed: boolean;
}): ChannelConnectionView {
  if (!input.sessionCoherent || !input.selectionReady || !input.hasWorkspace) return 'loading';
  if (!input.canManage || input.accessRefused) return 'noAccess';
  if (!input.isWebPlatform && !input.hasNativeReadConnection) return 'unsupportedPlatform';
  if (input.accessFailed) return 'accessUnconfirmed';
  return 'ready';
}
