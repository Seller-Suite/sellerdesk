import type { Permission } from '@repo/contracts';
import type { ReactNode } from 'react';

// Channels whose staged synthetic lifecycle a host may mount; Messenger has none.
export type SyntheticChannelKey = 'whatsapp' | 'instagram';

// The authenticated scope a synthetic lifecycle is bound to. The signal aborts as soon as this scope is retired.
export type SyntheticChannelScope = {
  workspaceId: string;
  memberId: string;
  actorUserId: string;
  /** The permissions the canonical member proof reports for this member in this workspace. */
  permissions: readonly Permission[];
  authSignal: AbortSignal;
};

// Optional synthetic lifecycle renderers. Absent means off: nothing synthetic is mounted and nothing is requested.
export type SyntheticChannelRenderers = Partial<
  Record<SyntheticChannelKey, (scope: SyntheticChannelScope) => ReactNode>
>;

// What the channel-connection page can truthfully show; each value is a distinct state of the visit.
export type ChannelConnectionView =
  'loading' | 'noAccess' | 'accessUnconfirmed' | 'unsupportedPlatform' | 'ready';

// How a channel card describes connecting: not built yet for this channel, or not supported at all.
export type ChannelCardAvailability = 'notAvailable' | 'unsupported';

// The parts of the auth session the page reads; the app passes the session hook's result as it is.
export type ChannelSessionState = {
  isPending: boolean;
  isRefetching?: boolean;
  error?: unknown;
  data?: { user: { id: string }; session?: { id: string; userId: string } | null } | null;
};
