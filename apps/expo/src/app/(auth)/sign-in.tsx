import { SignInScreen } from '@repo/auth';
import { Banner } from '@repo/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import {
  AUTH_PARAMS,
  AUTH_ROUTES,
  REQUEST_CODE_PARAM_VALUE,
  SOCIAL_SIGN_IN_FAILED_MESSAGE,
  VERIFY_EMAIL_ORIGINS,
} from '@/auth/constants';
import { useAuthActions } from '@/auth/hooks/useAuthActions';
import { useSocialProviders } from '@/auth/hooks/useSocialProviders';

// Sign-in route: connects the sign-in screen to the auth actions and sends each outcome to its next screen.
export default function SignInRoute() {
  const router = useRouter();
  const actions = useAuthActions();
  const providers = useSocialProviders();
  const { error } = useLocalSearchParams<{ error?: string }>();

  return (
    <View className="flex-1 bg-canvas">
      {error ? (
        <View className="px-4 pt-2">
          <Banner tone="error">{SOCIAL_SIGN_IN_FAILED_MESSAGE}</Banner>
        </View>
      ) : null}
      <SignInScreen
        providers={providers}
        onSignIn={actions.signInWithIdentifier}
        onSocialSignIn={actions.signInWithSocial}
        onCreateAccount={() => router.push(AUTH_ROUTES.SIGN_UP)}
        onForgotPassword={() => router.push(AUTH_ROUTES.FORGOT_PASSWORD)}
        onVerificationRequired={(email) =>
          router.replace({
            pathname: AUTH_ROUTES.VERIFY_EMAIL,
            params: {
              [AUTH_PARAMS.EMAIL]: email,
              [AUTH_PARAMS.REQUEST_CODE]: REQUEST_CODE_PARAM_VALUE,
              [AUTH_PARAMS.FROM]: VERIFY_EMAIL_ORIGINS.SIGN_IN,
            },
          })
        }
        onSignedIn={() => router.replace(AUTH_ROUTES.WORKSPACE_HOME)}
      />
    </View>
  );
}
