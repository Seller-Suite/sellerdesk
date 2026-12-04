import { emailAddressSchema } from '@repo/contracts';
import type { Href, useRouter } from 'expo-router';

import { AUTH_ROUTES } from './constants';
import type { RouteAccess, RouteAccessInput, SocialCallbackUrls } from './types';

/** The navigation calls needed to go back when possible and otherwise land on a known screen. */
export type BackNavigation = Pick<ReturnType<typeof useRouter>, 'back' | 'canGoBack' | 'replace'>;

/** Decides which route groups a session can reach; signed-in users see the workspace, and admin access requires verified email. */
export function resolveRouteAccess({
  hasSession,
  emailVerified,
  isAdmin,
  isAccountReadyHeld,
}: RouteAccessInput): RouteAccess {
  const canUseWorkspace = hasSession && !isAccountReadyHeld;

  return {
    canUseWorkspace,
    canUseAdmin: canUseWorkspace && emailVerified && isAdmin,
    canUseAuth: !canUseWorkspace,
  };
}

/** Returns the email from a route parameter when it is a valid address, otherwise undefined. */
export function readEmailParam(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  const parsed = emailAddressSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Goes back when the stack has history, otherwise replaces the current screen with the fallback. */
export function navigateBackOr(navigation: BackNavigation, fallbackHref: Href): void {
  if (navigation.canGoBack()) {
    navigation.back();
    return;
  }

  navigation.replace(fallbackHref);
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
