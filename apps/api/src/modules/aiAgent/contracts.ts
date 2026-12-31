import { MAX_MINOR_UNITS } from '@repo/contracts';
import { z } from 'zod';
import {
  MAX_DRAFT_LINES,
  MAX_DRAFT_QUANTITY,
  MAX_HISTORY_MESSAGES,
  MAX_TEXT_LENGTH,
} from './constants';

/** Reject empty or oversized text before applying normalization. */
const boundedText = () => z.string().max(MAX_TEXT_LENGTH).trim().min(1);

export const agentScopeSchema = z.strictObject({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
});

const historyMessageSchema = z.strictObject({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
  role: z.enum(['customer', 'seller']),
  text: boundedText(),
});

export const agentContextSchema = z.strictObject({
  scope: agentScopeSchema,
  history: z.array(historyMessageSchema).min(1).max(MAX_HISTORY_MESSAGES),
});

const draftLineSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.int().min(1).max(MAX_DRAFT_QUANTITY),
});

// Agent proposals are not commands. The model cannot choose a tenant, customer,
// destination, price, order status, confirmation, or payment state.
export const agentActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('suggest_reply'), text: boundedText() }),
  z.strictObject({
    kind: z.literal('draft_order'),
    lines: z.array(draftLineSchema).min(1).max(MAX_DRAFT_LINES),
  }),
  z.strictObject({
    kind: z.literal('handoff'),
    reason: z.enum(['unclear', 'sensitive', 'disputed', 'out_of_policy', 'unavailable_data']),
    summary: boundedText(),
  }),
]);

export type AgentScope = z.infer<typeof agentScopeSchema>;
export type AgentContext = z.infer<typeof agentContextSchema>;
export type AgentAction = z.infer<typeof agentActionSchema>;

/**
 * A catalog row as the server-authorized resolver reports it. Strict, so an unexpected field fails safe,
 * and it names its workspace so a row from another tenant is refused even if the resolver misbehaves.
 */
export const catalogVariantSchema = z.strictObject({
  workspaceId: z.uuid(),
  variantId: z.uuid(),
  status: z.enum(['active', 'archived']),
  productName: boundedText(),
  variantLabel: boundedText().nullable(),
  unitPriceMinor: z.int().min(0).max(MAX_MINOR_UNITS),
  currency: z.string().regex(/^[A-Z]{3}$/),
  availableQuantity: z.int().min(0).max(MAX_MINOR_UNITS),
});

export type CatalogVariant = z.infer<typeof catalogVariantSchema>;

/**
 * What a provider transport may answer. Strict, so an answer that smuggles other fields, or that is a bare
 * action instead of an envelope, is not trusted. A proposal inside it is still parsed as an agent action.
 */
export const agentTransportResponseSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('proposal'), proposal: z.unknown() }),
  z.strictObject({ outcome: z.literal('refused') }),
]);

export type AgentTransportResponse = z.infer<typeof agentTransportResponseSchema>;
