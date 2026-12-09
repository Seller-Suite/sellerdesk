import { Redirect } from 'expo-router';

import { AUTH_ROUTES } from '@/auth/constants';

// The workspace root has no screen of its own, so it opens the landing screen, the Unified Inbox.
export default function WorkspaceIndexRoute() {
  return <Redirect href={AUTH_ROUTES.WORKSPACE_HOME} />;
}
