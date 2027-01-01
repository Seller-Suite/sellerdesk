import type { Permission } from '@repo/contracts';

import type { InstagramPhase } from './types';

/** Setup page the server's Instagram setup link must point at; any other path is refused. */
export const INSTAGRAM_SETUP_PATH = '/connect/instagram';

/** Only a member who may manage channels can start or reconnect Instagram. */
export const INSTAGRAM_CONNECT_PERMISSION: Permission = 'channels.manage';

/** HTTP statuses that mean the server refused this visit; trying again cannot help. */
export const REFUSAL_STATUSES: readonly number[] = [401, 403, 404];

/** Exact names, each once, that the setup link fragment carries. */
export const SETUP_FRAGMENT_KEYS = ['workspaceId', 'ticket'] as const;

/** Anything at or below space, DEL, C1 controls, Unicode whitespace and backslash never belongs in a setup link. */
export const SETUP_URL_FORBIDDEN_CHARACTERS =
  /[\u0000-\u0020\u007f-\u00a0\\\u1680\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\ufeff]/;

/** A workspace identifier as it appears in the link: a raw UUID, never percent-encoded. */
export const SETUP_WORKSPACE_ID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Hostnames where plain HTTP is accepted for local development. */
export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Window width from which the connection card sits beside its actions. */
export const WIDE_LAYOUT_MIN_WIDTH = 768;

/** Channel states in which a reconnect attempt is offered; it must keep the linked account. */
export const RECONNECT_CHANNEL_STATES = [
  'reauthorization_required',
  'disconnected',
  'error',
] as const;

/** Attempt results after which a fresh attempt is offered; `forbidden` is a permission refusal, not a retry. */
export const RESTARTABLE_STATUSES = ['failed', 'cancelled', 'expired'] as const;

/** The terminal phase of a visit whose access was refused or retired. */
export const REFUSED_PHASE: InstagramPhase = { kind: 'refused' };
