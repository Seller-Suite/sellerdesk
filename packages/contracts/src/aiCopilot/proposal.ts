import { z } from 'zod';

import { MAX_MINOR_UNITS } from '../orders/constants';
import {
  AI_COPILOT_DRAFT_MAX_LINES,
  AI_COPILOT_DRAFT_MAX_QUANTITY,
  AI_COPILOT_HANDOFF_CAUSES,
  AI_COPILOT_HANDOFF_REASONS,
  AI_COPILOT_TEXT_MAX_LENGTH,
} from './constants';

/** Reject empty or oversized text before trimming, so a provider cannot smuggle in a huge body. */
const proposalText = () => z.string().max(AI_COPILOT_TEXT_MAX_LENGTH).trim().min(1);

/** The workspace and conversation a proposal was prepared for; the client discards it when the selection moved on. */
export const aiCopilotScopeSchema = z.strictObject({
  workspaceId: z.uuid(),
  conversationId: z.uuid(),
});

/** One draft order line with the catalog's current name, price and the stock that was available when checked. */
export const aiCopilotDraftLineSchema = z.strictObject({
  variantId: z.uuid(),
  quantity: z.int().min(1).max(AI_COPILOT_DRAFT_MAX_QUANTITY),
  productName: proposalText(),
  variantLabel: proposalText().nullable(),
  unitPriceMinor: z.int().min(0).max(MAX_MINOR_UNITS),
  currency: z.string().regex(/^[A-Z]{3}$/),
  availableQuantity: z.int().min(0).max(MAX_MINOR_UNITS),
});

/**
 * One proposal for the seller to review. It is data only: a reply is a suggestion, a draft order is never
 * executable and holds no stock, and a handoff asks a person to take over.
 */
export const aiCopilotProposalSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('suggest_reply'),
    scope: aiCopilotScopeSchema,
    text: proposalText(),
  }),
  z.strictObject({
    kind: z.literal('draft_order'),
    scope: aiCopilotScopeSchema,
    executable: z.literal(false),
    lines: z.array(aiCopilotDraftLineSchema).min(1).max(AI_COPILOT_DRAFT_MAX_LINES),
  }),
  z.strictObject({
    kind: z.literal('handoff'),
    scope: aiCopilotScopeSchema,
    reason: z.enum(AI_COPILOT_HANDOFF_REASONS),
    summary: proposalText(),
    cause: z.enum(AI_COPILOT_HANDOFF_CAUSES),
  }),
]);

/** The response to a proposal request. `draftOnly` is always true: nothing in it was sent or saved. */
export const aiCopilotProposalResponseSchema = z.strictObject({
  proposal: aiCopilotProposalSchema,
  draftOnly: z.literal(true),
  generatedAt: z.iso.datetime(),
});

/** A stale canonical visit may only narrow server authority, never supply it. */
export const aiCopilotActorRequestSchema = z.strictObject({
  expectedMemberId: z.uuid(),
  /** The strict mounted client additionally names its exact current user; old member-only clients still work. */
  expectedUserId: z.uuid().optional(),
});

/** The member is attested from server authority and must match the requesting canonical visit. */
export const aiCopilotActorResponseSchema = aiCopilotProposalResponseSchema.extend({
  memberId: z.uuid(),
  /** Attested only when a strict client requests exact user binding. */
  userId: z.uuid().optional(),
});

export type AiCopilotScope = z.infer<typeof aiCopilotScopeSchema>;
export type AiCopilotDraftLine = z.infer<typeof aiCopilotDraftLineSchema>;
export type AiCopilotProposal = z.infer<typeof aiCopilotProposalSchema>;
export type AiCopilotProposalResponse = z.infer<typeof aiCopilotProposalResponseSchema>;
