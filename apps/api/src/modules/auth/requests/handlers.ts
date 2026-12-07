import {
  AUTH_ERROR_CODES,
  authEmailSchema,
  emailCodeSchema,
  verifyEmailCodeSchema,
} from '@repo/contracts';

import { OTP_PURPOSE } from '../otp/constants';
import type { AuthHandler, AuthRequestOptions } from '../types';
import { authErrorResponse, deriveDisplayName, normalizeAuthResponse } from '../utils';
import { PROFILE_UPDATE_SCHEMA, SOCIAL_AUTH_SCHEMA, SEND_CODE_SCHEMA } from './constants';
import {
  emailUnavailable,
  forwardAuthRequest,
  parseAuthRequestBody,
  validateAndHandleAuthRequest,
} from './utils';

/** Returns the throttled response for a code send that arrived before the cooldown or hourly cap allowed it. */
function resendTooSoonResponse(retryAfterSeconds: number) {
  return authErrorResponse(AUTH_ERROR_CODES.RESEND_TOO_SOON, { retryAfterSeconds });
}

/** Returns the throttled response for a code entry that arrived after the attempt budget was spent. */
function tooManyAttemptsResponse(retryAfterSeconds: number) {
  return authErrorResponse(AUTH_ERROR_CODES.TOO_MANY_ATTEMPTS, { retryAfterSeconds });
}

/** Sends a sign-in or verification code within the address cooldown and hourly cap. */
export async function handleVerificationCodeResend(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  const parsed = await parseAuthRequestBody(request, SEND_CODE_SCHEMA);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email, type } = parsed.data;
  const cooldown = await options.otpGuards.reserveResend(type, email);
  if (!cooldown.allowed) {
    return resendTooSoonResponse(cooldown.retryAfter);
  }

  const hourly = await options.otpGuards.reserveHourlySend(type, email);
  if (!hourly.allowed) {
    return resendTooSoonResponse(hourly.retryAfter);
  }

  // Better Auth stores a code before it decides whether to mail one, so a verified account is answered here instead.
  // The reply matches Better Auth's success body, so a caller cannot tell a verified account from an unverified one.
  if (
    type === OTP_PURPOSE.EMAIL_VERIFICATION &&
    (await options.findEmailAccount(email))?.emailVerified
  ) {
    return Response.json({ success: true });
  }

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    type,
  });
  return normalizeAuthResponse(response, 'send-code');
}

/** Verifies the email with its code within the attempt budget; success also signs the user in through Better Auth. */
export async function handleVerificationCodeCheck(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  const parsed = await parseAuthRequestBody(request, verifyEmailCodeSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email, code } = parsed.data;
  const attempt = await options.otpGuards.reserveAttempt(OTP_PURPOSE.EMAIL_VERIFICATION, email);
  if (!attempt.allowed) {
    return tooManyAttemptsResponse(attempt.retryAfter);
  }

  const response = await forwardAuthRequest(request, authHandler, { email, otp: code });
  return normalizeAuthResponse(response, 'verify-code');
}

/** Requests an OTP for a replacement address; Better Auth binds the code to the signed-in user. */
export async function handleEmailChangeRequest(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) return emailUnavailable();

  const parsed = await parseAuthRequestBody(request, authEmailSchema);
  if (!parsed.success) return parsed.response;

  const response = await forwardAuthRequest(request, authHandler, { newEmail: parsed.data.email });
  return normalizeAuthResponse(response, 'send-code');
}

/** Confirms a replacement address with a code and the current session. */
export async function handleEmailChangeConfirmation(request: Request, authHandler: AuthHandler) {
  const parsed = await parseAuthRequestBody(request, verifyEmailCodeSchema);
  if (!parsed.success) return parsed.response;

  const { email, code } = parsed.data;
  const response = await forwardAuthRequest(request, authHandler, { newEmail: email, otp: code });
  return normalizeAuthResponse(response, 'verify-code');
}

/** Allows the provider and callback fields for social sign-in or linking. */
export function handleSocialAuth(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, SOCIAL_AUTH_SCHEMA);
}

/** Handles a profile update with the display name as the only editable field. */
export function handleProfileUpdate(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PROFILE_UPDATE_SCHEMA);
}

/** Validates a sign-in code within the attempt budget and lets Better Auth establish the session. */
export async function handleSignInCode(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  const parsed = await parseAuthRequestBody(request, emailCodeSchema);
  if (!parsed.success) return parsed.response;

  const { email, code } = parsed.data;
  const attempt = await options.otpGuards.reserveAttempt(OTP_PURPOSE.SIGN_IN, email);
  if (!attempt.allowed) return tooManyAttemptsResponse(attempt.retryAfter);

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    otp: code,
    name: deriveDisplayName(email),
  });
  return normalizeAuthResponse(response, 'verify-code');
}
