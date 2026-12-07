import { authClient } from '@/lib/authClient';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';

/** Hosts both business setup and the plan review step in the existing onboarding route. */
export default function CreateWorkspaceRoute() {
  const { data } = authClient.useSession();
  return <OnboardingScreen key={data?.user.id} userId={data?.user.id} />;
}
