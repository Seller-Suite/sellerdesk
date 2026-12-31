import type { Permission } from '../permissions';

/** Every permission a member needs to request a proposal: read the thread, be allowed to reply, and see the catalog. */
export const AI_COPILOT_REQUIRED_PERMISSIONS = [
  'inbox.read',
  'inbox.reply',
  'products.read',
] as const satisfies readonly Permission[];

/** The path segment that groups the seller copilot's draft-only endpoints under a workspace. */
export const AI_COPILOT_ROUTE_SEGMENT = 'ai-copilot';

/** The path segment under a conversation that requests one draft-only proposal. */
export const AI_COPILOT_PROPOSALS_SEGMENT = 'proposals';

/** Longest suggested reply or handoff summary the copilot may return; the seller may edit it before copying. */
export const AI_COPILOT_TEXT_MAX_LENGTH = 2000;

/** Most lines a draft order proposal may hold. */
export const AI_COPILOT_DRAFT_MAX_LINES = 20;

/** Largest quantity of one variant a draft order line may hold. */
export const AI_COPILOT_DRAFT_MAX_QUANTITY = 1000;

/** Why the copilot asks a person to take over a conversation. */
export const AI_COPILOT_HANDOFF_REASONS = [
  'unclear',
  'sensitive',
  'disputed',
  'out_of_policy',
  'unavailable_data',
] as const;

/** What caused a handoff: the model asked for it (`provider`) or the system detected a failure. */
export const AI_COPILOT_HANDOFF_CAUSES = [
  'provider',
  'provider_error',
  'provider_timeout',
  'malformed_output',
  'history_unavailable',
  'catalog_unavailable',
  'item_unavailable',
] as const;

/** The three kinds of proposal. None of them sends a message, creates an order or holds stock. */
export const AI_COPILOT_PROPOSAL_KINDS = ['suggest_reply', 'draft_order', 'handoff'] as const;
