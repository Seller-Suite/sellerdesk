import { RecoveryScreen } from '@repo/auth';
import { useLocalSearchParams, useRouter } from 'expo-router';

import { authClient } from '@/lib/authClient';

export default function ResetPasswordRoute() {
  const router = useRouter();
  const { refetch } = authClient.useSession();
  const { error, token } = useLocalSearchParams<{ error?: string; token?: string }>();
  const validToken = typeof token === 'string' && token.length > 0 && !error;

  return (
    <RecoveryScreen
      mode="reset"
      invalidLink={!validToken}
      onBack={() => router.replace('/auth')}
      submit={async (newPassword) => {
        if (!validToken) return 'This reset link is invalid or expired.';
        const result = await authClient.resetPassword({ newPassword, token });
        if (result.error) return result.error.message ?? 'Could not reset your password.';
        await refetch().catch(() => undefined);
        return undefined;
      }}
    />
  );
}
