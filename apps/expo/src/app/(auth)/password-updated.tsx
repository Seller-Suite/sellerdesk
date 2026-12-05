import { PasswordUpdatedScreen } from '@repo/auth';
import { useRouter } from 'expo-router';

import { AUTH_ROUTES } from '@/auth/constants';

// Password-updated route: confirms the reset and sends the user back to sign-in.
export default function PasswordUpdatedRoute() {
  const router = useRouter();

  return <PasswordUpdatedScreen onBackToSignIn={() => router.replace(AUTH_ROUTES.SIGN_IN)} />;
}
