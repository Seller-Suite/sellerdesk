import { toApiError, useApiClient } from '@repo/api-client';
import { AuthScreen, RecoveryScreen, useCreateUser } from '@repo/auth';
import { useQuery } from '@tanstack/react-query';
import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Platform } from 'react-native';

import { authClient } from '@/lib/authClient';

export default function AuthRoute() {
  const signUp = useCreateUser(authClient.signUp.email);
  const client = useApiClient();
  const { error, verified } = useLocalSearchParams<{ error?: string; verified?: string }>();
  const { data: session } = authClient.useSession();
  const [recovery, setRecovery] = useState<{ mode: 'forgot' | 'verify'; email?: string }>();
  const { data } = useQuery({
    queryKey: ['auth', 'providers'],
    queryFn: async () => {
      const response = await client.api.auth.providers.$get();
      if (!response.ok) {
        throw await toApiError(response);
      }
      return response.json();
    },
  });

  if (recovery) {
    return (
      <RecoveryScreen
        mode={recovery.mode}
        initialValue={recovery.email ?? session?.user.email}
        onBack={() => setRecovery(undefined)}
        submit={async (email) => {
          const result =
            recovery.mode === 'forgot'
              ? await authClient.requestPasswordReset({ email })
              : await authClient.sendVerificationEmail({ email });
          return result.error?.message;
        }}
      />
    );
  }

  const notice =
    error === 'email_not_verified'
      ? 'Check your email to verify your account before signing in.'
      : error
        ? verified
          ? 'This verification link is invalid or expired. Request a new link.'
          : 'Could not finish social sign-in. Try again or use your email.'
        : verified
          ? 'Email verified. You can now sign in.'
          : undefined;

  return (
    <AuthScreen
      initialNotice={notice}
      onForgotPassword={() => setRecovery({ mode: 'forgot' })}
      onResendVerification={(email) => setRecovery({ mode: 'verify', email })}
      providers={data?.providers}
      signIn={async ({ email, password }) => {
        const result = email.includes('@')
          ? await authClient.signIn.email({ email, password })
          : await authClient.signIn.username({ username: email, password });
        if (result.error?.code === 'EMAIL_NOT_VERIFIED') {
          setRecovery({ mode: 'verify', email: email.includes('@') ? email : undefined });
        }
        return result.error?.message;
      }}
      signInSocial={async (provider) => {
        // Browsers resolve relative redirects against the API, while Expo resolves them to deep links.
        const webOrigin = Platform.OS === 'web' ? window.location.origin : undefined;
        const result = await authClient.signIn.social({
          provider,
          callbackURL: webOrigin ? new URL('/', webOrigin).href : '/',
          errorCallbackURL: webOrigin ? new URL('/auth', webOrigin).href : '/auth',
        });
        return result.error?.message;
      }}
      signUp={signUp}
    />
  );
}
