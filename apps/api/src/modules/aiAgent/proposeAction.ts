import { AGENT_HANDOFF_SUMMARIES } from './constants';
import { agentScopeSchema, type AgentAction, type AgentScope } from './contracts';
import { AgentContextError, AgentTimeoutError } from './errors';
import type {
  AgentHandoffCause,
  AgentProposalDependencies,
  AgentProposalResult,
  DraftOrderLine,
} from './types';
import {
  clampTimeout,
  createAgentContext,
  indexCatalogRows,
  validateAgentAction,
  withTimeout,
} from './utils';

/** Builds a system handoff with a fixed summary, so no conversation or provider text is carried along. */
function systemHandoff(
  scope: AgentScope,
  cause: AgentHandoffCause,
  reason: 'unclear' | 'unavailable_data'
): AgentProposalResult {
  return { kind: 'handoff', scope, reason, summary: AGENT_HANDOFF_SUMMARIES[cause], cause };
}

/** Maps a failed outside call to its handoff cause; only the kind of failure is kept, never its message. */
function providerFailureCause(error: unknown): AgentHandoffCause {
  return error instanceof AgentTimeoutError ? 'provider_timeout' : 'provider_error';
}

/**
 * Checks each draft line against the current catalog for the authorized workspace. The price and name come
 * from the catalog, never the model. Any missing, archived, foreign or short-stocked variant, or a resolver
 * failure, becomes a handoff and no draft is produced. A draft holds no stock and is not an order.
 */
async function resolveDraft(
  deps: AgentProposalDependencies,
  scope: AgentScope,
  action: Extract<AgentAction, { kind: 'draft_order' }>,
  timeoutMs: number
): Promise<AgentProposalResult> {
  const variantIds = action.lines.map((line) => line.variantId.toLowerCase());
  let rows: unknown;
  try {
    rows = await withTimeout(
      (options) => deps.catalog.resolveVariants(scope.workspaceId, variantIds, options),
      timeoutMs
    );
  } catch {
    return systemHandoff(scope, 'catalog_unavailable', 'unavailable_data');
  }
  const catalog = indexCatalogRows(scope.workspaceId, variantIds, rows);
  if (!catalog) {
    return systemHandoff(scope, 'catalog_unavailable', 'unavailable_data');
  }
  const lines: DraftOrderLine[] = [];
  for (const line of action.lines) {
    const row = catalog.get(line.variantId.toLowerCase());
    if (!row || row.status !== 'active' || row.availableQuantity < line.quantity) {
      return systemHandoff(scope, 'item_unavailable', 'unavailable_data');
    }
    lines.push({
      variantId: row.variantId,
      quantity: line.quantity,
      productName: row.productName,
      variantLabel: row.variantLabel,
      unitPriceMinor: row.unitPriceMinor,
      currency: row.currency,
      availableQuantity: row.availableQuantity,
    });
  }
  return { kind: 'draft_order', scope, executable: false, lines };
}

/**
 * Asks the injected provider for one proposal about one conversation and returns it as data, never as an
 * action: it does not send a message, create or change an order, or reserve stock, and it has no write
 * dependency to do so. The scope must already be authorized by the server. An invalid scope or a history
 * that is malformed, oversized or from another conversation or workspace throws `AgentContextError`
 * before the provider is invoked. After that every failure (a history or provider error or timeout,
 * output that fails the strict schema, a draft the current catalog cannot cover) returns a typed handoff
 * with a fixed summary. Nothing is logged here, and raw history or provider errors are never returned.
 */
export async function proposeAgentAction(
  deps: AgentProposalDependencies,
  authorizedScope: AgentScope
): Promise<AgentProposalResult> {
  const parsedScope = agentScopeSchema.safeParse(authorizedScope);
  if (!parsedScope.success) {
    throw new AgentContextError();
  }
  const scope = parsedScope.data;
  const timeoutMs = clampTimeout(deps.timeoutMs);

  let history: unknown;
  try {
    history = await withTimeout((options) => deps.history.readHistory(scope, options), timeoutMs);
  } catch {
    return systemHandoff(scope, 'history_unavailable', 'unavailable_data');
  }
  let context;
  try {
    context = createAgentContext(scope, history);
  } catch {
    throw new AgentContextError();
  }

  // Access can change while the history was read, so authorize again before any provider is invoked.
  await deps.revalidate?.();

  let proposal: unknown;
  try {
    proposal = await withTimeout((options) => deps.provider.propose(context, options), timeoutMs);
  } catch (error) {
    return systemHandoff(scope, providerFailureCause(error), 'unavailable_data');
  }
  // The provider can be slow: authorize again before its output is used or the catalog is read.
  await deps.revalidate?.();
  let action: AgentAction;
  try {
    action = validateAgentAction(scope, proposal).action;
  } catch {
    return systemHandoff(scope, 'malformed_output', 'unclear');
  }

  if (action.kind === 'suggest_reply') {
    return { kind: 'suggest_reply', scope, text: action.text };
  }
  if (action.kind === 'handoff') {
    return {
      kind: 'handoff',
      scope,
      reason: action.reason,
      summary: action.summary,
      cause: 'provider',
    };
  }
  return resolveDraft(deps, scope, action, timeoutMs);
}
