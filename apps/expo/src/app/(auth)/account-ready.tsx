import { AccountReadyScreen } from '@repo/auth';
import { useRouter } from 'expo-router';

import { releaseAccountReadyHold } from '@/auth/accountReadyHold';
import { AUTH_ROUTES } from '@/auth/constants';

// Account-ready route: ends the hold and then enters the workspace when the user continues.
export default function AccountReadyRoute() {
  const router = useRouter();

  return (
    <AccountReadyScreen
      onContinue={() => {
        releaseAccountReadyHold();
        router.replace(AUTH_ROUTES.WORKSPACE_HOME);
      }}
    />
  );
}
