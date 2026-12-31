import { z } from 'zod';

import { CONNECT_STATES, RETURN_TARGETS } from './constants';

/** Lifetime of a connect ticket in minutes (docs/unified-inbox/04 §5.9, Q-48). */
export const CONNECT_TICKET_TTL_MINUTES = 60;

/** Safe, user-presentable codes stored in `failure_reason`; never a provider message, token or identifier. */
export const CONNECT_FAILURE_REASONS = [
  'provider_rejected',
  'provider_timeout',
  'wrong_account',
  'not_ready',
  'forbidden',
  'provider_unconfirmed',
  'superseded',
] as const;

/** Outcomes of `complete` after the ticket was consumed; the attempt row carries the same status. */
export const CONNECT_COMPLETE_STATUSES = ['completed', 'failed', 'unknown'] as const;

/** A ticket is 32 random bytes in base64url. */
export const CONNECT_TICKET_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Meta business and phone number identifiers are decimal strings. */
const META_IDENTIFIER_PATTERN = /^\d{1,32}$/;

export const connectTicketSchema = z.string().regex(CONNECT_TICKET_PATTERN);

/** Start a WhatsApp connect; history import is not part of the launch contract, so unknown keys are refused (D-20). */
export const whatsappConnectStartInputSchema = z.strictObject({
  returnTarget: z.enum(RETURN_TARGETS),
  reconnectChannelId: z.uuid().optional(),
});

/** The ticket only ever travels inside `setupUrl`'s fragment. */
export const whatsappConnectStartResultSchema = z.strictObject({
  attemptId: z.uuid(),
  setupUrl: z.string().max(2048),
  expiresAt: z.iso.datetime(),
});

/** Ticket-authenticated completion posted by the setup page once the signup dialog finished. */
export const whatsappConnectCompleteInputSchema = z.strictObject({
  ticket: connectTicketSchema,
  code: z.string().min(1).max(2048),
  wabaId: z.string().regex(META_IDENTIFIER_PATTERN),
  phoneNumberId: z.string().regex(META_IDENTIFIER_PATTERN),
});

export const whatsappConnectCompleteResultSchema = z.strictObject({
  attemptId: z.uuid(),
  status: z.enum(CONNECT_COMPLETE_STATUSES),
  failureReason: z.enum(CONNECT_FAILURE_REASONS).nullable(),
  returnUrl: z.string().max(2048),
});

/** Status of one attempt as its starting member may read it; `expired` is derived once an open attempt passes its expiry. */
export const connectAttemptStatusSchema = z.strictObject({
  attemptId: z.uuid(),
  channelType: z.enum(['whatsapp', 'instagram']),
  status: z.enum(CONNECT_STATES),
  failureReason: z.enum(CONNECT_FAILURE_REASONS).nullable(),
  resultChannelId: z.uuid().nullable(),
  expiresAt: z.iso.datetime(),
});

export const channelDisconnectResultSchema = z.strictObject({
  channelId: z.uuid(),
  status: z.literal('disconnected'),
});

export type WhatsappConnectStartInput = z.infer<typeof whatsappConnectStartInputSchema>;
export type WhatsappConnectStartResult = z.infer<typeof whatsappConnectStartResultSchema>;
export type WhatsappConnectCompleteInput = z.infer<typeof whatsappConnectCompleteInputSchema>;
export type WhatsappConnectCompleteResult = z.infer<typeof whatsappConnectCompleteResultSchema>;
export type ConnectAttemptStatus = z.infer<typeof connectAttemptStatusSchema>;
export type ChannelDisconnectResult = z.infer<typeof channelDisconnectResultSchema>;
export type ConnectState = (typeof CONNECT_STATES)[number];
export type ConnectFailureReason = (typeof CONNECT_FAILURE_REASONS)[number];
