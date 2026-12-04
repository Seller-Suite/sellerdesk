import { SignUpScreen } from '@repo/auth';
import { useRouter } from 'expo-router';

import { AUTH_PARAMS, AUTH_ROUTES, VERIFY_EMAIL_ORIGINS } from '@/auth/constants';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { useSocialProviders } from '@/auth/hooks/useSocialProviders';
import { navigateBackOr } from '@/auth/utils';

// Sign-up route: creates the account, then moves to email verification with the address.
export default function SignUpRoute() {
  const router = useRouter();
  const actions = useAuthActions();
  const providers = useSocialProviders();

  return (
    <SignUpScreen
      providers={providers}
      onSocialSignIn={actions.signInWithSocial}
      onSignUp={actions.signUpWithEmail}
      onSignIn={() => navigateBackOr(router, AUTH_ROUTES.SIGN_IN)}
      onForgotPassword={() => router.push(AUTH_ROUTES.FORGOT_PASSWORD)}
      onVerificationRequired={(email) =>
        router.replace({
          pathname: AUTH_ROUTES.VERIFY_EMAIL,
          params: {
            [AUTH_PARAMS.EMAIL]: email,
            [AUTH_PARAMS.FROM]: VERIFY_EMAIL_ORIGINS.SIGN_UP,
          },
        })
      }
    />
  );
}
