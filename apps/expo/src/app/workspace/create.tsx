import { CreateWorkspaceScreen } from '@repo/auth';
import { useState } from 'react';

import { useWorkspaceSetup } from '@/workspaces/hooks/useWorkspaceSetup';
import { getDeviceCountry } from '@/workspaces/utils';

/** First-run business setup; once the workspace exists the workspace gate in the root layout leads on to home. */
export default function CreateWorkspaceRoute() {
  const { createWorkspace } = useWorkspaceSetup();
  // Read once so the country does not change under the seller while the form is open.
  const [initialCountry] = useState(getDeviceCountry);

  return (
    <CreateWorkspaceScreen initialCountry={initialCountry} onCreateWorkspace={createWorkspace} />
  );
}
