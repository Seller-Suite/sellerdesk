// Order detail route at /orders/:orderId: a thin adapter that passes the order id, the signed-in user and the selected workspace, with what the member may do there, to the order detail screen.
import { OrderDetailScreen } from '@repo/orders';
import { useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

// Goes back to the screen the seller came from, or to the inbox when the order was opened with no history to return to.
function returnToPreviousScreen() {
  if (router.canGoBack()) {
    router.back();
    return;
  }
  router.replace('/inbox');
}

// Renders the order detail once a user and a workspace are known; until then nothing is read, so no request runs without both.
// When the server refuses the read, the workspaces list is refetched so the permissions the app holds catch up with the server.
export default function OrderDetailRoute() {
  const { orderId } = useLocalSearchParams<{ orderId: string }>();
  const { selectedWorkspace } = useWorkspaceContext();
  const { data: session } = authClient.useSession();
  const queryClient = useQueryClient();
  const userId = session?.user?.id;

  if (!selectedWorkspace || !userId) {
    return null;
  }

  return (
    <OrderDetailScreen
      onAccessLost={() => void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY })}
      onBack={returnToPreviousScreen}
      orderId={orderId}
      workspace={{
        userId,
        workspaceId: selectedWorkspace.id,
        permissions: selectedWorkspace.permissions,
      }}
    />
  );
}
