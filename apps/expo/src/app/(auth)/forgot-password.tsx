import { ForgotPasswordScreen } from '@repo/auth';
import { useRouter } from 'expo-router';

import { AUTH_PARAMS, AUTH_ROUTES } from '@/auth/constants';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { navigateBackOr } from '@/auth/utils';

// Forgot-password route: requests a recovery code and moves on to entering it.
export default function ForgotPasswordRoute() {
  const router = useRouter();
  const actions = useAuthActions();

  return (
    <ForgotPasswordScreen
      onRequestCode={actions.requestRecoveryCode}
      onBack={() => navigateBackOr(router, AUTH_ROUTES.SIGN_IN)}
      onCodeSent={(email) =>
        router.push({
          pathname: AUTH_ROUTES.VERIFY_RECOVERY_CODE,
          params: { [AUTH_PARAMS.EMAIL]: email },
        })
      }
    />
  );
}
