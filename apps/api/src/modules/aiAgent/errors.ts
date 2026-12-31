/** The authorized scope or the conversation history is not valid; the provider is never invoked. */
export class AgentContextError extends Error {
  constructor() {
    super('invalid_agent_context');
    this.name = 'AgentContextError';
  }
}

/** A provider, reader or resolver call outlived its bound. */
export class AgentTimeoutError extends Error {
  constructor() {
    super('agent_timeout');
    this.name = 'AgentTimeoutError';
  }
}

/** Which authorization check failed when access was lost while a request was in flight. */
export type AgentAccessLostKind = 'unauthorized' | 'workspace' | 'forbidden' | 'conversation';

/** The caller's session, membership, permissions or conversation changed mid-request; nothing may be returned. */
export class AgentAccessLostError extends Error {
  readonly kind: AgentAccessLostKind;

  /** Creates the error carrying only which check failed, never any request or provider content. */
  constructor(kind: AgentAccessLostKind) {
    super('agent_access_lost');
    this.name = 'AgentAccessLostError';
    this.kind = kind;
  }
}

/** The provider call was cancelled, or its answer arrived after cancellation, so the answer is dropped. */
export class AgentProviderCancelledError extends Error {
  /** Creates the error with a fixed message and no request or provider content. */
  constructor() {
    super('agent_provider_cancelled');
    this.name = 'AgentProviderCancelledError';
  }
}
