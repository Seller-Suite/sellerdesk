import { useApiClient } from '@repo/api-client';
import { AdminUsersScreen, type AdminReadScope } from '@repo/auth';
import { UserRole } from '@repo/contracts';
import { LoadingScreen } from '@repo/ui';
import { useCallback, useState } from 'react';

import { resolveRouteAccess } from '@/auth/utils';
import { authClient } from '@/lib/authClient';

/**
 * Reads users only for one coherent session whose user is a verified administrator, and only while that session is
 * settled (not pending, refetching or errored). The screen stays mounted through a revalidation but hides and drops
 * everything meanwhile. A changed account, session or API client retires the earlier visit. A scope the server
 * refused stays refused until the session or account changes, so re-proving the session cannot loop. The server
 * still enforces its own admin guard.
 */
export default function AdminRoute() {
  const client = useApiClient();
  const { data, isPending, isRefetching, error, refetch } = authClient.useSession();
  const [binding, setBinding] = useState({ client, revision: 0 });
  const clientRevision = binding.client === client ? binding.revision : binding.revision + 1;
  if (binding.client !== client) setBinding({ client, revision: clientRevision });
  const [refusedScopeKey, setRefusedScopeKey] = useState<string | null>(null);

  const user = data?.user;
  const session = data?.session;
  const coherent = Boolean(user?.id) && Boolean(session?.id) && session?.userId === user?.id;
  const canUseAdmin =
    coherent && user
      ? resolveRouteAccess({
          hasSession: true,
          emailVerified: user.emailVerified === true,
          isAdmin: 'role' in user && user.role === UserRole.ADMIN,
        }).canUseAdmin
      : false;
  const candidateKey =
    canUseAdmin && user && session ? JSON.stringify([user.id, session.id, clientRevision]) : null;
  // Remembers the refusal for this exact scope and re-proves the session; the memory ends when the scope changes.
  const handleAccessLost = useCallback(() => {
    setRefusedScopeKey(candidateKey);
    void refetch();
  }, [candidateKey, refetch]);

  const settled = !isPending && !isRefetching && !error;
  if (!data || !user || !session) return settled ? null : <LoadingScreen />;

  const scope: AdminReadScope | null =
    canUseAdmin && candidateKey !== refusedScopeKey
      ? { adminId: user.id, sessionId: session.id, clientRevision }
      : null;

  return <AdminUsersScreen onAccessLost={handleAccessLost} ready={settled} scope={scope} />;
}
