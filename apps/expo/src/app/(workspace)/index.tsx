import { Redirect } from 'expo-router';

// The workspace root has no screen of its own yet, so it opens the overview.
export default function WorkspaceIndexRoute() {
  return <Redirect href="/home" />;
}
