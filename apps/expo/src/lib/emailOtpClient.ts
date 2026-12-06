import type * as Contracts from '@repo/contracts';
import type { BetterAuthClientPlugin } from 'better-auth/client';

type EmailInput = ReturnType<typeof Contracts.authEmailSchema.parse>;
type EmailCodeInput = ReturnType<typeof Contracts.emailCodeSchema.parse>;

// Sends SellerDesk's public OTP payloads using Better Auth's platform-aware transport.
export function sellerDeskEmailOtpClient() {
  return {
    id: 'sellerdesk-email-otp',
    getActions($fetch, $store) {
      return {
        emailOtp: {
          // Requests an email code for new or returning users.
          sendSignInCode(body: EmailInput) {
            return $fetch<{ success: boolean }>('/email-otp/send-verification-otp', {
              method: 'POST',
              body: { ...body, type: 'sign-in' },
            });
          },
          // Establishes the session and refreshes the session store after the cookie is saved.
          async signIn(body: EmailCodeInput) {
            const result = await $fetch('/sign-in/email-otp', { method: 'POST', body });
            if (!result.error) $store.notify('$sessionSignal');
            return result;
          },
          // Requests a new verification code for an email address.
          sendVerificationOtp(body: EmailInput) {
            return $fetch<{ success: boolean }>('/email-otp/send-verification-otp', {
              method: 'POST',
              body,
            });
          },
          // Verifies the code and refreshes the session after Better Auth stores the new cookie.
          async verifyEmail(body: EmailCodeInput) {
            const result = await $fetch<{ status: boolean }>('/email-otp/verify-email', {
              method: 'POST',
              body,
            });
            if (!result.error) $store.notify('$sessionSignal');
            return result;
          },
          // Sends a code for a replacement email using the current session.
          requestEmailChange(body: EmailInput) {
            return $fetch<{ success: boolean }>('/email-otp/request-email-change', {
              method: 'POST',
              body,
            });
          },
          // Applies the verified replacement email and refreshes the current session.
          async confirmEmailChange(body: EmailCodeInput) {
            const result = await $fetch<{ success: boolean }>('/email-otp/change-email', {
              method: 'POST',
              body,
            });
            if (!result.error) $store.notify('$sessionSignal');
            return result;
          },
        },
      };
    },
  } satisfies BetterAuthClientPlugin;
}
