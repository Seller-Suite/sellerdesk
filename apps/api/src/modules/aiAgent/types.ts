import type { AgentAction, AgentContext, AgentScope } from './contracts';
import type { AGENT_HANDOFF_SUMMARIES } from './constants';

/** Options the service gives a provider call; the signal aborts when the bound passes. */
export type AgentCallOptions = { signal: AbortSignal };

// Adapters are selected server-side. Their returned data is untrusted until parsed.
// Each invocation receives only its own request context; no shared agent state is required.
export interface TextAgentProvider {
  propose(context: AgentContext, options?: AgentCallOptions): Promise<unknown>;
}

/**
 * Reads the conversation history for a scope the server has already authorized. It is trusted to filter by
 * that scope and to leave out private notes, but its result is still parsed and scope-checked.
 */
export interface AgentHistoryReader {
  readHistory(scope: AgentScope, options?: AgentCallOptions): Promise<unknown>;
}

/**
 * Looks up the current catalog state of variants inside one authorized workspace. It reports price and
 * available stock; the model never supplies either. Its result is untrusted until parsed.
 */
export interface AgentCatalogResolver {
  resolveVariants(
    workspaceId: string,
    variantIds: string[],
    options?: AgentCallOptions
  ): Promise<unknown>;
}

export type AgentHandoffCause = keyof typeof AGENT_HANDOFF_SUMMARIES;

/** One draft line with the catalog's current name, price and the stock that was available when checked. */
export type DraftOrderLine = {
  variantId: string;
  quantity: number;
  productName: string;
  variantLabel: string | null;
  unitPriceMinor: number;
  currency: string;
  availableQuantity: number;
};

/**
 * The outcome of one proposal. Nothing here is sent, saved or executed: a reply is a suggestion for the
 * seller, a draft is not an order and holds no stock, and a handoff asks a person to take over.
 */
export type AgentProposalResult =
  | { kind: 'suggest_reply'; scope: AgentScope; text: string }
  | { kind: 'draft_order'; scope: AgentScope; executable: false; lines: DraftOrderLine[] }
  | {
      kind: 'handoff';
      scope: AgentScope;
      reason: Extract<AgentAction, { kind: 'handoff' }>['reason'];
      summary: string;
      /** `provider` when the model asked for it; otherwise the system-detected cause. */
      cause: 'provider' | AgentHandoffCause;
    };

export type AgentProposalDependencies = {
  provider: TextAgentProvider;
  history: AgentHistoryReader;
  catalog: AgentCatalogResolver;
  /** Bound for each outside call, clamped to AGENT_MAX_TIMEOUT_MS. */
  timeoutMs?: number;
  /**
   * Re-checks the caller's authorization. It runs after the history is read and before the provider, and
   * again after the provider returns and before any catalog read. It throws `AgentAccessLostError` to refuse.
   */
  revalidate?: () => Promise<void>;
};

/** The conversation a proposal is requested for, checked against the workspace the server already authorized. */
export type AgentConversationScope = { workspaceId: string; conversationId: string };

/** Reports whether the conversation exists inside the workspace. A foreign or missing conversation is simply "no". */
export type AgentConversationAccess = (scope: AgentConversationScope) => Promise<boolean>;
