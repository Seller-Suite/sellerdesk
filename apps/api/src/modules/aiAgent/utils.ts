import { z } from 'zod';

import { AGENT_DEFAULT_TIMEOUT_MS, AGENT_MAX_TIMEOUT_MS } from './constants';
import {
  agentActionSchema,
  agentContextSchema,
  agentScopeSchema,
  catalogVariantSchema,
  type AgentAction,
  type AgentContext,
  type AgentScope,
  type CatalogVariant,
} from './contracts';
import { AgentTimeoutError } from './errors';
import type { AgentCallOptions } from './types';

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

/** Clamps a requested bound to 1 ms up to the maximum, so a caller cannot make a call wait forever. */
export function clampTimeout(requested: number | undefined): number {
  if (requested === undefined || !Number.isFinite(requested)) {
    return AGENT_DEFAULT_TIMEOUT_MS;
  }
  return Math.min(Math.max(Math.trunc(requested), 1), AGENT_MAX_TIMEOUT_MS);
}

/**
 * Runs one outside call with a bound. When the bound passes the call's signal aborts and the result is a
 * timeout error; the timer is always cleared, so nothing is left pending after the call settles.
 */
export async function withTimeout<T>(
  run: (options: AgentCallOptions) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AgentTimeoutError());
    }, timeoutMs);
  });
  try {
    return await Promise.race([run({ signal: controller.signal }), expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Parses resolver output into catalog rows by id, or null when any row is malformed, foreign or unrequested. */
export function indexCatalogRows(
  workspaceId: string,
  requestedIds: string[],
  rows: unknown
): Map<string, CatalogVariant> | null {
  const parsed = z.array(catalogVariantSchema).max(requestedIds.length).safeParse(rows);
  if (!parsed.success) {
    return null;
  }
  const requested = new Set(requestedIds);
  const byId = new Map<string, CatalogVariant>();
  for (const row of parsed.data) {
    const id = row.variantId.toLowerCase();
    if (
      row.workspaceId.toLowerCase() !== workspaceId.toLowerCase() ||
      !requested.has(id) ||
      byId.has(id)
    ) {
      return null;
    }
    byId.set(id, row);
  }
  return byId;
}
