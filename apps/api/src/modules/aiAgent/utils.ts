import {
  agentActionSchema,
  agentContextSchema,
  agentScopeSchema,
  type AgentAction,
  type AgentContext,
  type AgentScope,
} from './contracts';

/** Validate a fresh context against server-authorized scope, rejecting rather than filtering mixed tenants. */
export function createAgentContext(authorizedScope: AgentScope, history: unknown): AgentContext {
  const scope = agentScopeSchema.parse(authorizedScope);
  const context = agentContextSchema.parse({ scope, history });
  if (
    context.history.some(
      (message) =>
        message.workspaceId !== scope.workspaceId || message.conversationId !== scope.conversationId
    )
  ) {
    throw new Error('Agent history scope mismatch');
  }
  return context;
}

/** Parse an untrusted proposal and bind it to server-authorized scope without executing it. */
export function validateAgentAction(
  authorizedScope: AgentScope,
  proposal: unknown
): { scope: AgentScope; action: AgentAction } {
  const scope = agentScopeSchema.parse(authorizedScope);
  const action = agentActionSchema.parse(proposal);
  if (
    action.kind === 'draft_order' &&
    new Set(action.lines.map((line) => line.variantId.toLowerCase())).size !== action.lines.length
  ) {
    throw new Error('Duplicate draft variant');
  }
  return { scope, action };
}
