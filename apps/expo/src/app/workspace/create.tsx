import { useQueryClient } from '@tanstack/react-query';

import { authClient } from '@/lib/authClient';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';

/** Hosts both business setup and the plan step in the existing onboarding route, and gives the header account button its sign-out. */
export default function CreateWorkspaceRoute() {
  const { data } = authClient.useSession();
  const queryClient = useQueryClient();

  /** Signs out and clears cached data; resolves false when the sign-out was refused or could not be reached. */
  async function signOutSeller() {
    const result = await authClient.signOut();
    if (result.error) return false;
    queryClient.clear();
    return true;
  }

  return <OnboardingScreen key={data?.user.id} onSignOut={signOutSeller} userId={data?.user.id} />;
}
