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
import { emailUnavailable, forwardValidatedInput } from './utils';

/** Validates signup details and adds the server-owned verification callback. */
export async function handleSignup(
  request: Request,
  forward: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return forwardValidatedInput(
    request,
    forward,
    signupSchema.transform((signup) => ({
      ...signup,
      callbackURL: new URL(VERIFICATION_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates email and password sign-in credentials. */
export function handleEmailSignIn(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, EMAIL_SIGN_IN_SCHEMA);
}

/** Validates username and password sign-in credentials. */
export function handleUsernameSignIn(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, USERNAME_SIGN_IN_SCHEMA);
}

/** Allows the provider and callback fields for social sign-in or linking. */
export function handleSocialAuth(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, SOCIAL_AUTH_SCHEMA);
}

/** Validates the email and sets the verification callback before resending. */
export async function handleVerificationEmail(
  request: Request,
  forward: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return forwardValidatedInput(
    request,
    forward,
    authEmailSchema.transform(({ email }) => ({
      email,
      callbackURL: new URL(VERIFICATION_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates the email and sets the server-owned reset redirect. */
export async function handlePasswordResetRequest(
  request: Request,
  forward: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  return forwardValidatedInput(
    request,
    forward,
    authEmailSchema.transform(({ email }) => ({
      email,
      redirectTo: new URL(RESET_CALLBACK, options.webOrigin).href,
    }))
  );
}

/** Validates the reset token and new password. */
export function handlePasswordReset(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, PASSWORD_RESET_SCHEMA);
}

/** Validates the current and replacement passwords. */
export function handlePasswordChange(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, PASSWORD_CHANGE_SCHEMA);
}

/** Forwards the display name as the only editable profile field. */
export function handleProfileUpdate(request: Request, forward: AuthHandler) {
  return forwardValidatedInput(request, forward, PROFILE_UPDATE_SCHEMA);
}
