import { normalizeEmail } from './utils';
import type { SessionIdentity } from './utils';

// Runtime-only record of verifications whose outcome is unknown, held above the screen so it outlives the flow and the route.
// It holds one opaque entry per session and never any code, recipient, draft or other private text, and it is never persisted.
const unresolvedBySession = new Map<string, string>();

/** Builds the opaque per-session slot for an identity. */
function sessionSlot(identity: SessionIdentity) {
  return JSON.stringify([identity.userId, identity.sessionId]);
}

/** Records that a verify for this exact identity was sent and its outcome is not yet proven. */
export function markVerificationUnresolved(identity: SessionIdentity) {
  unresolvedBySession.set(sessionSlot(identity), normalizeEmail(identity.email));
}

/** Reports whether this exact user, session and address still has a verify with an unproven outcome. */
export function isVerificationUnresolved(identity: SessionIdentity) {
  return unresolvedBySession.get(sessionSlot(identity)) === normalizeEmail(identity.email);
}

/** Forgets the record after a definitive refusal proved nothing was applied. */
export function clearVerificationUnresolved(identity: SessionIdentity) {
  if (isVerificationUnresolved(identity)) unresolvedBySession.delete(sessionSlot(identity));
}

/** Applies proof from a settled, coherent session: verified status or a changed address ends the unknown outcome. */
export function settleVerificationFromSession(identity: SessionIdentity) {
  const recorded = unresolvedBySession.get(sessionSlot(identity));
  if (recorded === undefined) return;
  if (recorded !== normalizeEmail(identity.email) || identity.isEmailVerified) {
    unresolvedBySession.delete(sessionSlot(identity));
  }
}

/** Drops every record; used when tests need a clean runtime. */
export function clearAllUnresolvedVerifications() {
  unresolvedBySession.clear();
}
