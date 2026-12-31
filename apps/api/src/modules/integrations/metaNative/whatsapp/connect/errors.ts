export const GATEWAY_FAILURE_KINDS = ['timeout', 'rejected', 'unavailable'] as const;
export type GatewayFailureKind = (typeof GATEWAY_FAILURE_KINDS)[number];

/** A provider call that did not produce a usable answer; carries only a coarse kind, never provider text. */
export class GatewayError extends Error {
  readonly kind: GatewayFailureKind;

  /** Records the coarse failure kind and nothing else, so provider detail cannot leak. */
  constructor(kind: GatewayFailureKind) {
    super(`gateway_${kind}`);
    this.name = 'GatewayError';
    this.kind = kind;
  }
}

/** A connect ticket that is unknown, used, expired or presented for another workspace. */
export class ConnectAttemptInvalidError extends Error {
  /** Names the failure without saying which of the causes applied. */
  constructor() {
    super('connect_attempt_invalid');
    this.name = 'ConnectAttemptInvalidError';
  }
}

/** The attempt was resolved, superseded or cancelled by someone else while this call was in flight. */
export class ConnectStaleError extends Error {
  /** Names the failure without saying which writer won. */
  constructor() {
    super('connect_attempt_stale');
    this.name = 'ConnectStaleError';
  }
}

/** The acting member no longer holds the original user binding, an active membership or the channel permission. */
export class ConnectForbiddenError extends Error {
  /** Maps to a generic 403 so no detail about the membership leaks. */
  constructor() {
    super('forbidden');
    this.name = 'ConnectForbiddenError';
  }
}

/** A WhatsApp attempt in this workspace has no confirmed outcome, so a new attempt waits for an authoritative provider readback. */
export class ConnectUnresolvedError extends Error {
  /** Maps to a 409; nothing in this module can resolve the earlier attempt. */
  constructor() {
    super('connect_attempt_unresolved');
    this.name = 'ConnectUnresolvedError';
  }
}

/** Raised when a channel is not a WhatsApp channel of the workspace. */
export class ChannelNotFoundError extends Error {
  /** Carries the code the route maps to 404 without naming the channel. */
  constructor() {
    super('channel_not_found');
    this.name = 'ChannelNotFoundError';
  }
}
