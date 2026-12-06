import { SignInScreen } from '@repo/auth';
import { Banner } from '@repo/ui';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { View } from 'react-native';

import { pasteFromClipboard } from '@/auth/clipboard';
import { AUTH_ROUTES, SOCIAL_SIGN_IN_FAILED_MESSAGE } from '@/auth/constants';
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
        onBack={router.canGoBack() ? router.back : undefined}
        onSendCode={actions.sendSignInCode}
        onSubmitCode={actions.submitSignInCode}
        onSocialSignIn={actions.signInWithSocial}
        onPasteFromClipboard={pasteFromClipboard}
        onSignedIn={() => router.replace(AUTH_ROUTES.WORKSPACE_HOME)}
      />
    </View>
  );
}
