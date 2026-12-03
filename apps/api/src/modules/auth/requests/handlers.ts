import { authEmailSchema, signupSchema } from '@repo/contracts';

import { VERIFICATION_CALLBACK } from '../constants';
import {
  EMAIL_SIGN_IN_SCHEMA,
  PASSWORD_CHANGE_SCHEMA,
  PASSWORD_RESET_SCHEMA,
  PROFILE_UPDATE_SCHEMA,
  RESET_CALLBACK,
  SOCIAL_AUTH_SCHEMA,
  USERNAME_SIGN_IN_SCHEMA,
} from './constants';
import type { AuthHandler, AuthRequestOptions } from '../types';
import { emailUnavailable, validateAndHandleAuthRequest } from './utils';

/** Validates signup details and adds the server-owned verification callback. */
export async function handleSignup(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return validateAndHandleAuthRequest(
    request,
    authHandler,
    signupSchema.transform((signup) => ({
      ...signup,
      callbackURL: new URL(VERIFICATION_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates email and password sign-in credentials. */
export function handleEmailSignIn(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, EMAIL_SIGN_IN_SCHEMA);
}

/** Validates username and password sign-in credentials. */
export function handleUsernameSignIn(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, USERNAME_SIGN_IN_SCHEMA);
}

/** Allows the provider and callback fields for social sign-in or linking. */
export function handleSocialAuth(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, SOCIAL_AUTH_SCHEMA);
}

/** Validates the email and sets the verification callback before resending. */
export async function handleVerificationEmail(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return validateAndHandleAuthRequest(
    request,
    authHandler,
    authEmailSchema.transform(({ email }) => ({
      email,
      callbackURL: new URL(VERIFICATION_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates the email and sets the server-owned reset redirect. */
export async function handlePasswordResetRequest(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return validateAndHandleAuthRequest(
    request,
    authHandler,
    authEmailSchema.transform(({ email }) => ({
      email,
      redirectTo: new URL(RESET_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates the reset token and new password. */
export function handlePasswordReset(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PASSWORD_RESET_SCHEMA);
}

/** Validates the current and replacement passwords. */
export function handlePasswordChange(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PASSWORD_CHANGE_SCHEMA);
}

/** Handles a profile update with the display name as the only editable field. */
export function handleProfileUpdate(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PROFILE_UPDATE_SCHEMA);
}
