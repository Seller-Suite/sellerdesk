import { ResetPasswordScreen } from '@repo/auth';
import { Redirect, useRouter } from 'expo-router';
import { useState } from 'react';

import { AUTH_ROUTES } from '@/auth/constants';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { clearPendingRecovery, getPendingRecovery } from '@/auth/recoveryCodeStore';
import { navigateBackOr } from '@/auth/utils';

// Reset-password route: uses the in-memory recovery code; without one (for example after a reload) it returns to forgot-password.
export default function ResetPasswordRoute() {
  const router = useRouter();
  const actions = useAuthActions();
  const [pending] = useState(() => getPendingRecovery());

  if (!pending) return <Redirect href={AUTH_ROUTES.FORGOT_PASSWORD} />;

  return (
    <ResetPasswordScreen
      email={pending.email}
      code={pending.code}
      onReset={(input) =>
        actions.resetPassword({ email: pending.email, code: pending.code, ...input })
      }
      onBack={() => {
        clearPendingRecovery();
        navigateBackOr(router, AUTH_ROUTES.FORGOT_PASSWORD);
      }}
      onPasswordUpdated={() => {
        clearPendingRecovery();
        router.replace(AUTH_ROUTES.PASSWORD_UPDATED);
      }}
    />
  );
}
