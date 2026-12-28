import type { AgentContext } from './contracts';

// Adapters are selected server-side. Their returned data is untrusted until parsed.
// Each invocation receives only its own request context; no shared agent state is required.
export interface TextAgentProvider {
  propose(context: AgentContext): Promise<unknown>;
}
