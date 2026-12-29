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
