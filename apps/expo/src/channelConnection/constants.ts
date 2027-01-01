import type { Permission } from '@repo/contracts';

// Route of the channel-connection page. The route file is added by the integration patch, not by this feature.
export const CHANNEL_CONNECTION_PATH = '/channels';

// The one permission that may read channel readiness or start any connection, as the server requires.
export const CHANNELS_MANAGE_PERMISSION: Permission = 'channels.manage';

// Statuses that mean the access this visit holds is gone, not that the service is briefly unavailable.
export const ACCESS_REFUSAL_STATUSES: readonly number[] = [401, 403, 404];

// Channel card key that has no connect flow at all.
export const UNSUPPORTED_CHANNEL_KEY = 'messenger';
