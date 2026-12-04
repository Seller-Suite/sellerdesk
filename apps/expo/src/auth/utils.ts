import { emailAddressSchema } from '@repo/contracts';
import type { Href, useRouter } from 'expo-router';

import {
  AUTH_ROUTES,
  DEFAULT_VERIFY_EMAIL_ORIGIN,
  VERIFY_EMAIL_BACK_TARGETS,
  VERIFY_EMAIL_ORIGINS,
} from './constants';
import type {
  RouteAccess,
  RouteAccessInput,
  SocialCallbackUrls,
  VerifyEmailBackTarget,
  VerifyEmailOrigin,
} from './types';

/** The navigation calls needed to go back when possible and otherwise land on a known screen. */
export type BackNavigation = Pick<ReturnType<typeof useRouter>, 'back' | 'canGoBack' | 'replace'>;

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

/** Returns the email from a route parameter when it is a valid address, otherwise undefined. */
export function readEmailParam(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;

  const parsed = emailAddressSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Returns the from parameter when it names an allowlisted verify-email origin, otherwise the default origin. */
export function readVerifyEmailOrigin(value: unknown): VerifyEmailOrigin {
  const matchedOrigin = Object.values(VERIFY_EMAIL_ORIGINS).find((origin) => origin === value);
  return matchedOrigin ?? DEFAULT_VERIFY_EMAIL_ORIGIN;
}

/** Looks up the route and label that the verify-email Back action uses for an origin. */
export function resolveVerifyEmailBackTarget(origin: VerifyEmailOrigin): VerifyEmailBackTarget {
  return VERIFY_EMAIL_BACK_TARGETS[origin];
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
