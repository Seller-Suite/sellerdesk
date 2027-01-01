import { ApiError } from '@repo/api-client';
import {
  CONNECT_TICKET_PATTERN,
  connectAttemptStatusSchema,
  whatsappConnectStartResultSchema,
  type ConnectAttemptStatus,
  type Permission,
} from '@repo/contracts';

import {
  INSTAGRAM_CONNECT_PERMISSION,
  INSTAGRAM_SETUP_PATH,
  LOOPBACK_HOSTS,
  RECONNECT_CHANNEL_STATES,
  REFUSAL_STATUSES,
  RESTARTABLE_STATUSES,
  SETUP_FRAGMENT_KEYS,
  SETUP_URL_FORBIDDEN_CHARACTERS,
  SETUP_WORKSPACE_ID_PATTERN,
} from './constants';
import { failureReasonStrings, instagramConnectStrings } from './strings';
import type { FailureKind, InstagramChannelRef, InstagramPhase } from './types';

/** Raised when a response is well formed but does not belong to the request that was made. */
export class InstagramResponseMismatchError extends Error {
  /** Names only the kind of mismatch; no identifier or URL is included. */
  constructor(what: string) {
    super(`Unexpected Instagram connect response: ${what}.`);
    this.name = 'InstagramResponseMismatchError';
  }
}

/** Whether the member may start or reconnect Instagram at all; without it nothing is requested. */
export function canManageInstagram(permissions: readonly Permission[]): boolean {
  return permissions.includes(INSTAGRAM_CONNECT_PERMISSION);
}

/** Compares two identifiers the way UUIDs are compared: case-insensitively. */
function sameId(a: string | null, b: string): boolean {
  return a !== null && a.toLowerCase() === b.toLowerCase();
}

/** Accepts only a bare HTTPS (or loopback HTTP) origin, so a loose value cannot widen the check; null if unusable. */
export function parseTrustedSetupOrigin(origin: string): string | null {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return null;
  }
  const safe =
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname));
  const hostOk = /^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/.test(url.hostname);
  return safe && hostOk && url.origin === origin ? url.origin : null;
}

/** Reads the raw fragment as exactly the expected keys, each once, with undecoded values; null if it is anything else. */
function parseSetupFragment(rawFragment: string): { workspaceId: string; ticket: string } | null {
  const found = new Map<string, string>();
  for (const part of rawFragment.split('&')) {
    const separator = part.indexOf('=');
    if (separator <= 0) return null;
    const key = part.slice(0, separator);
    const value = part.slice(separator + 1);
    if (!SETUP_FRAGMENT_KEYS.some((name) => name === key) || found.has(key) || value === '') {
      return null;
    }
    found.set(key, value);
  }
  const workspaceId = found.get('workspaceId');
  const ticket = found.get('ticket');
  if (found.size !== SETUP_FRAGMENT_KEYS.length || !workspaceId || !ticket) return null;
  return { workspaceId, ticket };
}

/**
 * Accepts only the exact setup link the server would build: no control, whitespace or backslash
 * character, exactly the trusted origin and Instagram setup path, and a fragment of exactly this
 * workspace and a well-formed ticket. Returns the link rebuilt from those validated parts.
 */
function canonicalSetupUrl(setupUrl: string, workspaceId: string, trustedOrigin: string): string {
  const prefix = `${trustedOrigin}${INSTAGRAM_SETUP_PATH}#`;
  if (SETUP_URL_FORBIDDEN_CHARACTERS.test(setupUrl) || !setupUrl.startsWith(prefix)) {
    throw new InstagramResponseMismatchError('setup link');
  }
  const fragment = parseSetupFragment(setupUrl.slice(prefix.length));
  if (
    !fragment ||
    !SETUP_WORKSPACE_ID_PATTERN.test(fragment.workspaceId) ||
    !sameId(fragment.workspaceId, workspaceId) ||
    !CONNECT_TICKET_PATTERN.test(fragment.ticket)
  ) {
    throw new InstagramResponseMismatchError('setup link');
  }
  return `${prefix}workspaceId=${workspaceId}&ticket=${fragment.ticket}`;
}

/** Validates a start response against the contract and the visit's workspace; returns only what the host may keep. */
export function parseStartResult(
  raw: unknown,
  workspaceId: string,
  trustedOrigin: string
): { attemptId: string; setupUrl: string } {
  const result = whatsappConnectStartResultSchema.parse(raw);
  return {
    attemptId: result.attemptId,
    setupUrl: canonicalSetupUrl(result.setupUrl, workspaceId, trustedOrigin),
  };
}

/**
 * Validates a status response and requires it to be this Instagram attempt, never another channel's
 * or attempt's. For a reconnect, any channel it reports must be exactly the one that was asked for,
 * and a completed reconnect must report it.
 */
export function parseAttemptStatus(
  raw: unknown,
  attemptId: string,
  reconnectChannelId?: string
): ConnectAttemptStatus {
  const status = connectAttemptStatusSchema.parse(raw);
  if (!sameId(status.attemptId, attemptId) || status.channelType !== 'instagram') {
    throw new InstagramResponseMismatchError('attempt');
  }
  const reported = status.resultChannelId;
  if (
    reconnectChannelId !== undefined &&
    (status.status === 'completed' || reported !== null) &&
    (reported === null || !sameId(reported, reconnectChannelId))
  ) {
    throw new InstagramResponseMismatchError('channel');
  }
  return status;
}

/** Sorts a failed call into refused access, a network failure, an untrusted response, or anything else. */
export function classifyFailure(error: unknown): FailureKind {
  if (error instanceof ApiError && REFUSAL_STATUSES.includes(error.status)) return 'refused';
  if (error instanceof TypeError) return 'offline';
  if (error instanceof InstagramResponseMismatchError) return 'invalid';
  if (error instanceof Error && error.name === 'ZodError') return 'invalid';
  return 'other';
}

/** Whether the channel is in a state where reconnecting, with the same account, is offered. */
export function isReconnectable(channel: InstagramChannelRef | undefined): boolean {
  return channel !== undefined && RECONNECT_CHANNEL_STATES.some((state) => state === channel.state);
}

/** Whether a finished attempt may be followed by a fresh one. */
export function isRestartable(status: ConnectAttemptStatus | undefined): boolean {
  if (!status || !RESTARTABLE_STATUSES.some((value) => value === status.status)) return false;
  return !(status.status === 'failed' && status.failureReason === 'forbidden');
}

/** Plain words for an attempt's last verified result. */
export function describeAttempt(status: ConnectAttemptStatus | undefined): string {
  switch (status?.status) {
    case undefined:
      return instagramConnectStrings.waiting;
    case 'open':
      return instagramConnectStrings.attemptOpen;
    case 'calling_provider':
      return instagramConnectStrings.attemptCalling;
    case 'unknown':
      return instagramConnectStrings.attemptUnknown;
    case 'completed':
      return instagramConnectStrings.attemptCompleted;
    case 'cancelled':
      return instagramConnectStrings.attemptCancelled;
    case 'expired':
      return instagramConnectStrings.attemptExpired;
    case 'failed':
      return status.failureReason
        ? failureReasonStrings[status.failureReason]
        : instagramConnectStrings.attemptFailed;
  }
}

/** Plain words for the channel's own state, independent of any attempt. */
export function describeChannel(channel: InstagramChannelRef | undefined): string | null {
  switch (channel?.state) {
    case 'connected':
      return instagramConnectStrings.connected;
    case 'connecting':
      return instagramConnectStrings.connecting;
    case 'disconnected':
      return instagramConnectStrings.disconnected;
    case 'reauthorization_required':
      return instagramConnectStrings.reauthorizationRequired;
    case 'error':
      return instagramConnectStrings.channelError;
    default:
      return null;
  }
}

/** A new idle phase. Each one is a distinct object, so a handler rendered for one idle phase never matches another. */
export function createIdlePhase(): InstagramPhase {
  return { kind: 'idle' };
}
