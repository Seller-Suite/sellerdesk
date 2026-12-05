import {
  AUTH_ERROR_CODES,
  authEmailSchema,
  resetPasswordSchema,
  signUpSchema,
  verifyEmailCodeSchema,
  verifyRecoveryCodeSchema,
} from '@repo/contracts';

import { OTP_PURPOSE } from '../otp/constants';
import type { AuthHandler, AuthRequestOptions } from '../types';
import { authErrorResponse, deriveDisplayName, normalizeAuthResponse } from '../utils';
import {
  EMAIL_SIGN_IN_SCHEMA,
  PASSWORD_CHANGE_SCHEMA,
  PROFILE_UPDATE_SCHEMA,
  SOCIAL_AUTH_SCHEMA,
  USERNAME_SIGN_IN_SCHEMA,
} from './constants';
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

/** Creates an account after checking for an existing address and the hourly cap, then starts the resend cooldown for the code it sent. */
export async function handleSignup(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  const parsed = await parseAuthRequestBody(request, signUpSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email, password, displayName } = parsed.data;
  // Better Auth hides duplicate sign-ups behind a fake success when verification is required, so check first.
  if (await options.findEmailAccount(email)) {
    return authErrorResponse(AUTH_ERROR_CODES.EMAIL_ALREADY_REGISTERED);
  }

  // The first code counts toward the hourly cap, so sign-up cannot be used to get around it.
  const hourly = await options.otpGuards.reserveHourlySend(OTP_PURPOSE.EMAIL_VERIFICATION, email);
  if (!hourly.allowed) {
    return resendTooSoonResponse(hourly.retryAfter);
  }

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    password,
    name: displayName || deriveDisplayName(email),
  });
  // Better Auth sends the first code during sign-up, so the resend cooldown starts now.
  if (response.ok) {
    await options.otpGuards.reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email);
  }
  return normalizeAuthResponse(response, 'sign-up');
}

/** Sends a new verification code once the cooldown and hourly cap allow it, both applied whether or not the address has an account. An already verified account gets Better Auth's success reply without a code being stored or mailed. */
export async function handleVerificationCodeResend(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  const parsed = await parseAuthRequestBody(request, authEmailSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email } = parsed.data;
  const cooldown = await options.otpGuards.reserveResend(OTP_PURPOSE.EMAIL_VERIFICATION, email);
  if (!cooldown.allowed) {
    return resendTooSoonResponse(cooldown.retryAfter);
  }

  const hourly = await options.otpGuards.reserveHourlySend(OTP_PURPOSE.EMAIL_VERIFICATION, email);
  if (!hourly.allowed) {
    return resendTooSoonResponse(hourly.retryAfter);
  }

  // Better Auth stores a code before it decides whether to mail one, so a verified account is answered here instead.
  // The reply matches Better Auth's success body, so a caller cannot tell a verified account from an unverified one.
  const account = await options.findEmailAccount(email);
  if (account?.emailVerified) {
    return Response.json({ success: true });
  }

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    type: OTP_PURPOSE.EMAIL_VERIFICATION,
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

/** Sends a password recovery code once the cooldown and hourly cap allow it; the reply never reveals whether the address has an account. */
export async function handleRecoveryCodeRequest(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  if (!options.mailEnabled) {
    return emailUnavailable();
  }

  const parsed = await parseAuthRequestBody(request, authEmailSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email } = parsed.data;
  const cooldown = await options.otpGuards.reserveResend(OTP_PURPOSE.PASSWORD_RECOVERY, email);
  if (!cooldown.allowed) {
    return resendTooSoonResponse(cooldown.retryAfter);
  }

  const hourly = await options.otpGuards.reserveHourlySend(OTP_PURPOSE.PASSWORD_RECOVERY, email);
  if (!hourly.allowed) {
    return resendTooSoonResponse(hourly.retryAfter);
  }

  const response = await forwardAuthRequest(request, authHandler, { email });
  return normalizeAuthResponse(response, 'send-code');
}

/** Checks a recovery code without consuming it; a wrong code counts toward the lockout, while a correct one gives its attempt back for the reset. */
export async function handleRecoveryCodeCheck(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  const parsed = await parseAuthRequestBody(request, verifyRecoveryCodeSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email, code } = parsed.data;
  const attempt = await options.otpGuards.reserveAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, email);
  if (!attempt.allowed) {
    return tooManyAttemptsResponse(attempt.retryAfter);
  }

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    type: OTP_PURPOSE.PASSWORD_RECOVERY,
    otp: code,
  });
  // The reset that follows spends its own attempt, so a correct check must not also count against the budget.
  if (response.ok) {
    await options.otpGuards.releaseAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, email);
  }
  return normalizeAuthResponse(response, 'verify-code');
}

/** Sets a new password with a recovery code; Better Auth revokes the account's other sessions as part of the reset. */
export async function handleRecoveryPasswordReset(
  request: Request,
  authHandler: AuthHandler,
  options: AuthRequestOptions
) {
  const parsed = await parseAuthRequestBody(request, resetPasswordSchema);
  if (!parsed.success) {
    return parsed.response;
  }

  const { email, code, newPassword } = parsed.data;
  const attempt = await options.otpGuards.reserveAttempt(OTP_PURPOSE.PASSWORD_RECOVERY, email);
  if (!attempt.allowed) {
    return tooManyAttemptsResponse(attempt.retryAfter);
  }

  const response = await forwardAuthRequest(request, authHandler, {
    email,
    otp: code,
    password: newPassword,
  });
  return normalizeAuthResponse(response, 'verify-code');
}

/** Validates email and password sign-in credentials. */
export function handleEmailSignIn(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, EMAIL_SIGN_IN_SCHEMA, 'sign-in');
}

/** Validates username and password sign-in credentials. */
export function handleUsernameSignIn(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, USERNAME_SIGN_IN_SCHEMA, 'sign-in');
}

/** Allows the provider and callback fields for social sign-in or linking. */
export function handleSocialAuth(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, SOCIAL_AUTH_SCHEMA);
}

/** Validates the current and replacement passwords. */
export function handlePasswordChange(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PASSWORD_CHANGE_SCHEMA);
}

/** Handles a profile update with the display name as the only editable field. */
export function handleProfileUpdate(request: Request, authHandler: AuthHandler) {
  return validateAndHandleAuthRequest(request, authHandler, PROFILE_UPDATE_SCHEMA);
}
