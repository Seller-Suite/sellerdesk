import type * as Contracts from '@repo/contracts';
import type { BetterAuthClientPlugin } from 'better-auth/client';

import { SESSION_CONFIRMATION_TIMEOUT_MS, SESSION_NOT_CONFIRMED_ERROR } from './constants';

type EmailInput = ReturnType<typeof Contracts.authEmailSchema.parse>;
type EmailCodeInput = ReturnType<typeof Contracts.emailCodeSchema.parse>;

type SessionStore = Parameters<
  NonNullable<ReturnType<typeof sellerDeskEmailOtpClient>['getActions']>
>[1];

type SessionSnapshot = {
  data?: unknown;
  error?: unknown;
  isPending?: boolean;
  isRefetching?: boolean;
};

/** Refreshes the session store and resolves true only once the refreshed session holds a signed-in user. */
function confirmRefreshedSession($store: SessionStore): Promise<boolean> {
  const sessionAtom = $store.atoms.session as
    { listen(listener: (value: SessionSnapshot) => void): () => void } | undefined;
  // Without a session atom there is nothing to confirm against, so the sign-in is reported as unconfirmed.
  if (!sessionAtom) return Promise.resolve(false);

  return new Promise((resolve) => {
    let stopListening: () => void = () => {};
    const timer = setTimeout(() => finish(false), SESSION_CONFIRMATION_TIMEOUT_MS);

    // Stops listening and reports whether the session was confirmed.
    function finish(confirmed: boolean) {
      clearTimeout(timer);
      stopListening();
      resolve(confirmed);
    }

    // Waits out the pending or in-flight refresh, then accepts a user or fails on an error or a guest result.
    function inspect(snapshot: SessionSnapshot) {
      if (snapshot.isPending || snapshot.isRefetching) return;
      finish(Boolean(snapshot.data) && !snapshot.error);
    }

    stopListening = sessionAtom.listen(inspect);
    $store.notify('$sessionSignal');
  });
}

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
          // Establishes the session, then resolves only after the refreshed session confirms the user is signed in.
          async signIn(body: EmailCodeInput) {
            const result = await $fetch('/sign-in/email-otp', { method: 'POST', body });
            if (result.error) return result;
            const confirmed = await confirmRefreshedSession($store);
            return confirmed ? result : SESSION_NOT_CONFIRMED_ERROR;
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
