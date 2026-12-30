import { DEFINITIVE_REJECTION_CODES } from './constants';

/** Normalises an address so session and typed values compare equal regardless of case or padding. */
export function normalizeEmail(email: string | undefined) {
  return email?.trim().toLowerCase() ?? '';
}

type SessionSnapshot =
  | {
      session?: { id?: string | null; userId?: string | null } | null;
      user?: { id?: string | null; email?: string | null; emailVerified?: boolean | null } | null;
    }
  | null
  | undefined;

/** The account facts a flow is bound to, taken only from a session whose parts agree with each other. */
export type SessionIdentity = {
  userId: string;
  sessionId: string;
  email: string;
  isEmailVerified: boolean;
};

/** Returns the identity of a coherent session, or nothing when the session, its user or its address is missing or contradictory. */
export function resolveSessionIdentity(data: SessionSnapshot): SessionIdentity | undefined {
  const sessionId = data?.session?.id;
  const userId = data?.user?.id;
  const email = data?.user?.email;
  if (!sessionId || !userId || !email || !normalizeEmail(email)) return undefined;
  if (data.session?.userId !== userId) return undefined;

  return { userId, sessionId, email, isEmailVerified: Boolean(data.user?.emailVerified) };
}

/** Builds the identity of one signed-in visit; a new user, session or address retires the whole flow. */
export function buildFlowScopeKey(identity: SessionIdentity) {
  return JSON.stringify([identity.userId, identity.sessionId, normalizeEmail(identity.email)]);
}

/** Reports whether a failed verify is a server refusal that proves nothing was applied; transport loss, 5xx and unknown outcomes are not. */
export function isDefinitiveRejection(code: string, httpStatus: number | undefined) {
  return (
    DEFINITIVE_REJECTION_CODES.includes(code) &&
    httpStatus !== undefined &&
    httpStatus >= 400 &&
    httpStatus < 500
  );
}
