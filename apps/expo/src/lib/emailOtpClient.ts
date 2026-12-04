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
          // Requests a password recovery code for an email address.
          requestPasswordReset(body: EmailInput) {
            return $fetch<{ success: boolean }>('/email-otp/request-password-reset', {
              method: 'POST',
              body,
            });
          },
          // Checks a recovery code before password reset.
          checkVerificationOtp(body: EmailCodeInput) {
            return $fetch<{ success: boolean }>('/email-otp/check-verification-otp', {
              method: 'POST',
              body,
            });
          },
          // Sends both password fields so the dispatcher can validate the confirmation.
          resetPassword(body: Contracts.ResetPasswordInput) {
            return $fetch<{ success: boolean }>('/email-otp/reset-password', {
              method: 'POST',
              body,
            });
          },
        },
      };
    },
  } satisfies BetterAuthClientPlugin;
}
