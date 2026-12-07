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
