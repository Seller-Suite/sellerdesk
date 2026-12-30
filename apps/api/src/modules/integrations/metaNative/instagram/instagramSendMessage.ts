import { OUTBOUND_TEXT_MAX_LENGTH } from '@repo/contracts';
import { z } from 'zod';

import { replyWindow } from '../../../inbox/utils';
import {
  AUTH_PROVIDER_CODE,
  GRAPH_VERSION_PATTERN,
  INSTAGRAM_GRAPH_HOST,
  MAX_ID_LENGTH,
  RATE_LIMIT_PROVIDER_CODES,
} from './constants';
import type {
  InstagramSendInput,
  InstagramSendRequest,
  InstagramSendResult,
  InstagramSendTransport,
} from './types';

// The accepted-response shape is unverified until SP-03; anything without a message id is ambiguous.
const ACCEPTED = z.object({ message_id: z.string().min(1) });
const FAILED = z.object({
  error: z.object({ code: z.number().int().optional() }).optional(),
});

// Build a definitive, safe failure result.
function rejected(code: Extract<InstagramSendResult, { ok: false }>['code']): InstagramSendResult {
  return { ok: false, code, outcome: 'not_accepted' };
}

// An ambiguous attempt may have been delivered, so it is reported as unknown and never retried.
function unknown(): InstagramSendResult {
  return { ok: false, code: 'unknown_outcome', outcome: 'unknown' };
}

// Check every field that reaches the request URL, header or body.
function validInput(input: InstagramSendInput) {
  return (
    /^\d+$/.test(input.accountId) &&
    input.accountId.length <= MAX_ID_LENGTH &&
    /^\d+$/.test(input.recipientId) &&
    input.recipientId.length <= MAX_ID_LENGTH &&
    GRAPH_VERSION_PATTERN.test(input.graphApiVersion) &&
    input.token.trim().length > 0 &&
    !/[\r\n\0]/.test(input.token) &&
    input.content.trim().length > 0 &&
    input.content.length <= OUTBOUND_TEXT_MAX_LENGTH &&
    !input.content.includes('\0')
  );
}

/**
 * Prepare the text-only request for the Instagram messages endpoint. The token travels only in the
 * Authorization header, never in the URL or body. Returns null for invalid input. Nothing is sent.
 */
export function prepareInstagramTextRequest(
  input: InstagramSendInput
): InstagramSendRequest | null {
  if (!validInput(input)) return null;
  return {
    method: 'POST',
    url: `${INSTAGRAM_GRAPH_HOST}/${input.graphApiVersion}/${input.accountId}/messages`,
    headers: { authorization: `Bearer ${input.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      recipient: { id: input.recipientId },
      message: { text: input.content },
    }),
  };
}

// Classify a non-2xx response: only definitive provider answers are safe to call not accepted.
function classifyFailure(status: number, body: unknown): InstagramSendResult {
  const code = FAILED.safeParse(body).data?.error?.code;
  if (status === 429 || (code !== undefined && RATE_LIMIT_PROVIDER_CODES.includes(code)))
    return rejected('rate_limited');
  if (status === 401 || code === AUTH_PROVIDER_CODE) return rejected('channel_disconnected');
  if (status >= 400 && status < 500 && status !== 408) return rejected('provider_rejected');
  return unknown();
}

/**
 * Create a text sender over an injected transport so no network client lives in this module.
 * The server window gate runs on provider time before any call; an expired window never reaches
 * the transport. A thrown transport, a 5xx, or an accepted reply without an id is unknown_outcome.
 */
export function instagramSendMessage(transport: InstagramSendTransport) {
  return async (input: InstagramSendInput): Promise<InstagramSendResult> => {
    const request = prepareInstagramTextRequest(input);
    if (!request) return rejected('validation_failed');
    if (replyWindow(input.lastIncomingAt, input.now).status === 'expired')
      return rejected('window_expired');
    let response: Awaited<ReturnType<InstagramSendTransport>>;
    try {
      response = await transport(request);
    } catch {
      return unknown();
    }
    if (response.status >= 200 && response.status < 300) {
      const accepted = ACCEPTED.safeParse(response.body);
      return accepted.success
        ? { ok: true, providerMessageId: accepted.data.message_id }
        : unknown();
    }
    return classifyFailure(response.status, response.body);
  };
}
