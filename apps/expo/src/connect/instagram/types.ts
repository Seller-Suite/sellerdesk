import type { CHANNEL_STATES, ConnectAttemptStatus, Permission } from '@repo/contracts';

type ChannelState = (typeof CHANNEL_STATES)[number];

/** Who is looking and for which workspace; a change in any field ends the current visit. */
export type InstagramConnectScope = {
  workspaceId: string;
  memberId: string;
  actorUserId: string;
  /** Permissions the server resolved for this member in this workspace. */
  permissions: readonly Permission[];
  /** Aborted when the current session or actor is retired, even if the same user signs in again. */
  authSignal: AbortSignal;
};

/** The Instagram channel this card may reconnect, as the channel roster reports it. */
export type InstagramChannelRef = { channelId: string; state: ChannelState };

export type InstagramStartRequest = {
  workspaceId: string;
  returnTarget: 'web';
  reconnectChannelId?: string;
};

/**
 * Injected transport. No Instagram connect client exists in the shared API package yet, so this host
 * never reaches the network itself. Results are `unknown` on purpose: the host validates every one.
 */
export type InstagramConnectPort = {
  /** Bare origin of the trusted setup page; HTTPS, or HTTP on a loopback host. */
  trustedSetupOrigin: string;
  startAttempt: (
    request: InstagramStartRequest,
    options: { signal: AbortSignal }
  ) => Promise<unknown>;
  readAttempt: (
    workspaceId: string,
    attemptId: string,
    options: { signal: AbortSignal }
  ) => Promise<unknown>;
};

export type SyntheticInstagramConnectProps = {
  /** Default off: without `true` the card renders an unavailable notice and makes no request. */
  enabled?: boolean;
  scope: InstagramConnectScope;
  port: InstagramConnectPort;
  /** Current Instagram channel of this workspace, when the roster has one. */
  channel?: InstagramChannelRef;
  /** Opens a local synthetic setup page. The one-time URL is never stored or shown by this host. */
  openSyntheticSetup: (setupUrl: string) => void;
};

/** How a failed call is shown: refused access, a network failure, an untrusted response, or anything else. */
export type FailureKind = 'refused' | 'offline' | 'invalid' | 'other';

/** What the card can show; each value is a real, distinct state of the flow. */
export type InstagramPhase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | {
      kind: 'checking';
      attemptId: string;
      /** The channel this attempt was asked to reconnect, fixed when it was dispatched. */
      reconnectChannelId?: string;
      status?: ConnectAttemptStatus;
    }
  | {
      kind: 'attempt';
      attemptId: string;
      reconnectChannelId?: string;
      status?: ConnectAttemptStatus;
      /** Why the last manual status read did not update the result. */
      checkProblem?: 'offline' | 'failed' | 'invalid';
    }
  /** A start whose outcome cannot be known: a ticket may exist. Never retried in this opening. */
  | { kind: 'unconfirmed' }
  /** Access was refused or retired; nothing else about the workspace or channel is shown. */
  | { kind: 'refused' };
