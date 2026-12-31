import { UserRole } from '@repo/contracts';

import { AUTH_ROUTES } from './constants';
import type { RouteAccess, RouteAccessInput, SocialCallbackUrls } from './types';

/** Decides which route groups a session can reach; signed-in users see the workspace, and admin access requires verified email. */
export function resolveRouteAccess({
  hasSession,
  emailVerified,
  isAdmin,
}: RouteAccessInput): RouteAccess {
  const canUseWorkspace = hasSession;

  return {
    canUseWorkspace,
    canUseAdmin: canUseWorkspace && emailVerified && isAdmin,
    canUseAuth: !canUseWorkspace,
  };
}

/** Builds social sign-in callbacks: web needs absolute origin URLs, native uses paths that resolve as deep links. */
export function resolveSocialCallbackUrls(
  platformOS: string,
  webOrigin: string | undefined
): SocialCallbackUrls {
  if (platformOS !== 'web' || !webOrigin) {
    return { callbackURL: AUTH_ROUTES.WORKSPACE_HOME, errorCallbackURL: AUTH_ROUTES.SIGN_IN };
  }

  return {
    callbackURL: new URL(AUTH_ROUTES.WORKSPACE_HOME, webOrigin).href,
    errorCallbackURL: new URL(AUTH_ROUTES.SIGN_IN, webOrigin).href,
  };
}

/** Session fields needed to prove route authority; no cookie or token enters the route guard. */
export type SessionAuthorityInput = {
  data?: {
    user?: { id?: string; emailVerified?: boolean; role?: string | null } | null;
    session?: { id?: string; userId?: string } | null;
  } | null;
  isPending: boolean;
  isRefetching: boolean;
  error?: unknown;
};

export type SessionAuthority =
  | { kind: 'unsettled' }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; userId: string; sessionId: string };

/**
 * A cached user is not proof of a settled session. Missing data during refresh/error is not a
 * definitive logout; an incoherent non-null snapshot never grants route or mutation authority.
 */
export function resolveSessionAuthority(input: SessionAuthorityInput): SessionAuthority {
  if (input.isPending || input.isRefetching || input.error) return { kind: 'unsettled' };
  if (input.data === null) return { kind: 'signed-out' };
  const userId = input.data?.user?.id;
  const sessionId = input.data?.session?.id;
  if (!userId?.trim() || !sessionId?.trim() || input.data?.session?.userId !== userId) {
    return { kind: 'unsettled' };
  }
  return { kind: 'signed-in', userId, sessionId };
}

/** Central host adapter: undefined means keep the unresolved boundary covered, not the guest route. */
export function resolveSettledRouteAccess(input: SessionAuthorityInput): RouteAccess | undefined {
  const proof = resolveSessionAuthority(input);
  if (proof.kind === 'unsettled') return undefined;
  return resolveRouteAccess({
    hasSession: proof.kind === 'signed-in',
    emailVerified: input.data?.user?.emailVerified === true,
    isAdmin: input.data?.user?.role === UserRole.ADMIN,
  });
}
