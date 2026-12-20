import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';

import { AUTH_ROUTES } from '@/auth/constants';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';

/** Hosts both business setup and the plan step in the existing onboarding route, and gives the header account button its sign-out. */
export default function CreateWorkspaceRoute() {
  const { data } = authClient.useSession();
  const queryClient = useQueryClient();
  const router = useRouter();
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  const [createdWorkspaceId, setCreatedWorkspaceId] = useState<string>();
  const isCreatedWorkspaceListed =
    createdWorkspaceId !== undefined && workspaces.some(({ id }) => id === createdWorkspaceId);

  // Leaves setup once the new business is in the list, so the shell opens that business instead of this form.
  useEffect(() => {
    if (isCreatedWorkspaceListed) router.replace(AUTH_ROUTES.WORKSPACE_HOME);
  }, [isCreatedWorkspaceListed, router]);

  /** Selects the new business and remembers it, so the shell opens it once the list shows it. */
  function handleWorkspaceCreated(workspaceId: string) {
    selectWorkspace(workspaceId);
    setCreatedWorkspaceId(workspaceId);
  }

  /** Signs out and clears cached data; resolves false when the sign-out was refused or could not be reached. */
  async function signOutSeller() {
    const result = await authClient.signOut();
    if (result.error) return false;
    queryClient.clear();
    return true;
  }

  return (
    <OnboardingScreen
      key={data?.user.id}
      onSignOut={signOutSeller}
      onWorkspaceCreated={handleWorkspaceCreated}
      userId={data?.user.id}
    />
  );
}
