import { z } from 'zod';

import { CHANNEL_STATES } from './constants';

/** Page size used when the client does not ask for one, and the most it may ask for. */
export const TEMPLATE_CHOOSER_DEFAULT_LIMIT = 50;
export const TEMPLATE_CHOOSER_MAX_LIMIT = 100;
/** Longest language code and search text accepted (the language limit matches the send schema). */
export const TEMPLATE_LANGUAGE_MAX_LENGTH = 32;
/** Longest template name (matches the database check). */
export const TEMPLATE_NAME_MAX_LENGTH = 512;
export const TEMPLATE_SEARCH_MAX_LENGTH = 100;
/** Longest page token; it carries a template name (up to 512 characters) and a language code. */
export const TEMPLATE_CURSOR_MAX_LENGTH = 4096;

/** Why an approved template cannot be handed to a send yet; the server derives it from the send rules. */
export const TEMPLATE_UNSUPPORTED_REASONS = ['unsupported_header', 'unsupported_content'] as const;
export type TemplateUnsupportedReason = (typeof TEMPLATE_UNSUPPORTED_REASONS)[number];

/** Query-string values of GET …/inbox/channels/:channelId/templates; every value arrives as text. */
export const templateChooserQuerySchema = z.strictObject({
  /** Exact template name, used to re-verify one template just before it is handed off. */
  name: z.string().min(1).max(TEMPLATE_NAME_MAX_LENGTH).optional(),
  language: z.string().min(1).max(TEMPLATE_LANGUAGE_MAX_LENGTH).optional(),
  q: z
    .string()
    .trim()
    .min(1)
    .max(TEMPLATE_SEARCH_MAX_LENGTH)
    .refine((value) => !value.includes('\0'))
    .optional(),
  limit: z
    .string()
    .regex(/^[1-9]\d?$|^100$/)
    .transform(Number)
    .optional(),
  cursor: z
    .string()
    .min(1)
    .max(TEMPLATE_CURSOR_MAX_LENGTH)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional(),
});
export type TemplateChooserQuery = z.input<typeof templateChooserQuerySchema>;

/** A template button as the preview shows it: its kind and label, never its target. */
export const approvedTemplateButtonSchema = z.object({
  type: z.string().max(40),
  text: z.string().max(200),
});

/** One APPROVED template for the chooser; provider identifiers and credentials are never included. */
export const approvedTemplateSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(TEMPLATE_NAME_MAX_LENGTH),
  language: z.string().min(1).max(TEMPLATE_LANGUAGE_MAX_LENGTH),
  /** When the template row last changed; a different value means what was previewed is no longer current. */
  revision: z.iso.datetime(),
  category: z.string().nullable(),
  headerText: z.string().nullable(),
  bodyText: z.string().nullable(),
  footerText: z.string().nullable(),
  buttons: z.array(approvedTemplateButtonSchema),
  parameterCount: z.int().min(0),
  sendable: z.boolean(),
  unsupportedReason: z.enum(TEMPLATE_UNSUPPORTED_REASONS).nullable(),
});
export type ApprovedTemplate = z.infer<typeof approvedTemplateSchema>;

/** The channel the list was read for, so the chooser can explain a disconnected channel honestly. */
export const templateChooserChannelSchema = z.object({
  id: z.uuid(),
  type: z.literal('whatsapp'),
  status: z.enum(CHANNEL_STATES),
});

/**
 * Approved templates of one WhatsApp channel. `languages` lists every language that has an approved
 * template on the channel, whatever the filters; `lastSyncedAt` is the newest sync of any template row.
 */
export const templateChooserResponseSchema = z.object({
  channel: templateChooserChannelSchema,
  items: z.array(approvedTemplateSchema),
  cursor: z.string().nullable(),
  languages: z.array(z.string()),
  lastSyncedAt: z.iso.datetime().nullable(),
});
export type TemplateChooserResponse = z.infer<typeof templateChooserResponseSchema>;

/** What the chooser hands to its caller on an explicit pick: identity only, never parameters or content. */
export const templateSelectionSchema = z.strictObject({
  channelId: z.uuid(),
  name: z.string().min(1).max(TEMPLATE_NAME_MAX_LENGTH),
  language: z.string().min(1).max(TEMPLATE_LANGUAGE_MAX_LENGTH),
});
export type TemplateSelection = z.infer<typeof templateSelectionSchema>;
