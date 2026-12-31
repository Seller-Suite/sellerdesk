import { CONNECT_TICKET_PATTERN, connectAttemptStatusSchema } from '@repo/contracts';

import {
  EMBEDDED_SIGNUP_MESSAGE_TYPE,
  FRAGMENT_PARAMS,
  MAX_RETURN_URL_LENGTH,
  META_IDENTIFIER_PATTERN,
  RETURN_LINK_PATH,
  SIGNUP_MESSAGE_ORIGIN,
} from './constants';
import type { SetupEnvironment, SignupMessage } from './types';

/** Accepts only the exact origin Meta posts signup messages from, compared as a whole string. */
export function isExpectedSignupOrigin(origin: unknown): boolean {
  return origin === SIGNUP_MESSAGE_ORIGIN;
}

/** Reads the ticket and workspace id from the setup link's fragment; anything malformed gives null. */
export function readConnectFragment(fragment: string) {
  const params = new URLSearchParams(fragment.replace(/^#/, ''));
  const ticket = params.get(FRAGMENT_PARAMS.ticket);
  const workspaceId = params.get(FRAGMENT_PARAMS.workspaceId);
  if (!ticket || !CONNECT_TICKET_PATTERN.test(ticket)) return null;
  const parsedWorkspace = connectAttemptStatusSchema.shape.attemptId.safeParse(workspaceId);
  if (!parsedWorkspace.success) return null;
  return { ticket, workspaceId: parsedWorkspace.data };
}

/** Turns a Meta window message into a flow event; messages of any other type or shape are ignored. */
export function parseSignupMessage(data: unknown): SignupMessage | null {
  let message: unknown = data;
  if (typeof data === 'string') {
    try {
      message = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!message || typeof message !== 'object') return null;
  const { type, event, data: payload, nonce: rawNonce } = message as Record<string, unknown>;
  if (type !== EMBEDDED_SIGNUP_MESSAGE_TYPE) return null;
  // The nonce is only compared by the caller; a missing or non-string one simply never matches.
  const nonce = typeof rawNonce === 'string' ? rawNonce : null;
  const details =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  if (event === 'FINISH') {
    const wabaId = details.waba_id;
    const phoneNumberId = details.phone_number_id;
    return typeof wabaId === 'string' &&
      typeof phoneNumberId === 'string' &&
      META_IDENTIFIER_PATTERN.test(wabaId) &&
      META_IDENTIFIER_PATTERN.test(phoneNumberId)
      ? { kind: 'finish', wabaId, phoneNumberId, nonce }
      : { kind: 'failed', nonce };
  }
  if (event === 'CANCEL') {
    return details.error_message ? { kind: 'failed', nonce } : { kind: 'dismissed', nonce };
  }
  if (event === 'ERROR') return { kind: 'failed', nonce };
  return null;
}

/** Allows only the return link the server builds, for this web origin or the app's own scheme. */
export function isSafeReturnUrl(
  url: string,
  { webOrigin, appScheme }: { webOrigin: string; appScheme: string }
): boolean {
  if (url.length > MAX_RETURN_URL_LENGTH || /[\s\u0000-\u001f]/.test(url)) return false;
  return (
    url.startsWith(`${webOrigin}/${RETURN_LINK_PATH}?`) ||
    url.startsWith(`${appScheme}://${RETURN_LINK_PATH}?`)
  );
}

/** Reports whether a return link names this attempt and workspace, so a link for another attempt is never followed. */
export function isReturnLinkBound(
  url: string,
  { workspaceId, attemptId }: { workspaceId: string; attemptId: string }
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    !parsed.hash &&
    parsed.searchParams.get('workspaceId')?.toLowerCase() === workspaceId.toLowerCase() &&
    parsed.searchParams.get('attemptId')?.toLowerCase() === attemptId.toLowerCase()
  );
}

type HeldLink = { ticket: string; workspaceId: string } | null;
const heldLinks = new WeakMap<SetupEnvironment, HeldLink>();

/** Reads and clears the setup link's fragment once per environment and holds the ticket aside; only the workspace id is returned. */
export function readConnectLinkOnce(environment: SetupEnvironment) {
  if (!heldLinks.has(environment)) {
    const link = readConnectFragment(environment.readFragment());
    environment.clearFragment();
    heldLinks.set(environment, link);
  }
  const held = heldLinks.get(environment);
  return held ? { workspaceId: held.workspaceId } : null;
}

/** Returns the held ticket for the one submit, or null once it has been released. */
export function readHeldTicket(environment: SetupEnvironment) {
  return heldLinks.get(environment)?.ticket ?? null;
}

/** Forgets the held ticket so it cannot be used or leaked after the attempt ends. */
export function releaseConnectLink(environment: SetupEnvironment) {
  heldLinks.set(environment, null);
}
