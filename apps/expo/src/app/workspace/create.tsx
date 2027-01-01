import { useApiClient } from '@repo/api-client';
import { useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { AUTH_ROUTES } from '@/auth/constants';
import { useGuardedSignOut } from '@/auth/hooks/useGuardedSignOut';
import { useRootSessionDispatch } from '@/auth/rootSessionDispatch';
import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { SetupSessionContext } from '@/workspaces/hooks/useWorkspaceSetup';
import { OnboardingScreen } from '@/workspaces/onboardingScreen';

// A business just created, remembered with the exact seller, session and client that created it so nothing else inherits it.
type CreatedWorkspace = { identity: string; workspaceId: string };

// Gives each API client object a stable number, so a swapped client changes the identity string without exposing the object.
const clientNumbers = new WeakMap<object, number>();
let nextClientNumber = 0;

/** Returns the stable number of an API client object, assigning the next one the first time it is seen. */
function getClientNumber(client: object) {
  let clientNumber = clientNumbers.get(client);
  if (clientNumber === undefined) {
    nextClientNumber += 1;
    clientNumber = nextClientNumber;
    clientNumbers.set(client, clientNumber);
  }
  return clientNumber;
}

/**
 * Hosts both business setup and the plan step in the existing onboarding route, and gives the header account button its sign-out.
 * Creating is allowed only while the session is settled and coherent: not pending, not refetching, not errored, with a user id,
 * a session id and a session that belongs to that user. Otherwise the setup is told the seller is unknown, which retires any
 * create in flight (an unresolved create for the same seller is kept and can only be repeated as it was) and drops late callbacks.
 */
export default function CreateWorkspaceRoute() {
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const guard = useGuardedSignOut();
  const root = useRootSessionDispatch();
  const rootProof = root?.proof;
  const isRootCurrent = root?.isCurrent;
  const client = useApiClient();
  const router = useRouter();
  const { workspaces, selectWorkspace } = useWorkspaceContext();
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  const isCoherent = Boolean(userId) && Boolean(sessionId) && data?.session?.userId === userId;
  const matchesRoot =
    rootProof?.access?.canUseWorkspace === true &&
    rootProof.authority.kind === 'signed-in' &&
    rootProof.authority.userId === userId &&
    rootProof.authority.sessionId === sessionId;
  const isReady = isCoherent && !isPending && !isRefetching && !error && matchesRoot;
  // Only name the account once both the route and shared guard agree on the settled root.
  const account =
    isReady && guard.user ? { name: guard.user.name, email: guard.user.email } : undefined;
  // The seller and session only count while the session is ready; anything else is handed on as unknown.
  const readyUserId = isReady ? userId : undefined;
  const readySessionId = isReady ? sessionId : undefined;
  // One string for who is asking: the seller, the signed-in session and the API client. Any change opens a new setup.
  const identity = `${userId ?? ''}|${sessionId ?? ''}|${getClientNumber(client)}`;
  const [created, setCreated] = useState<CreatedWorkspace>();
  // One token per stretch of readiness for one identity. A created-callback is only honoured while its token is the live one,
  // so a callback from before a pending, refetching, errored or swapped session stays dead even after readiness returns.
  const epoch = useMemo(() => ({ identity, isReady, rootProof }), [identity, isReady, rootProof]);
  const liveEpochRef = useRef<typeof epoch>(undefined);
  const selectWorkspaceRef = useRef(selectWorkspace);
  const isCreatedWorkspaceListed =
    created !== undefined &&
    created.identity === identity &&
    workspaces.some(({ id }) => id === created.workspaceId);

  // Makes this epoch the live one, and ends it on unmount or when the next epoch starts.
  useLayoutEffect(() => {
    liveEpochRef.current = epoch;
    return () => {
      if (liveEpochRef.current === epoch) liveEpochRef.current = undefined;
    };
  }, [epoch]);

  // Keeps the latest selector without making it part of what a created-callback is bound to.
  useLayoutEffect(() => {
    selectWorkspaceRef.current = selectWorkspace;
  }, [selectWorkspace]);

  // Consult the live root at the action boundary; even a same-tick A→unsettled→A retires an old opening.
  const isEpochCurrent = useCallback(
    () =>
      epoch.isReady && liveEpochRef.current === epoch && isRootCurrent?.(epoch.rootProof) === true,
    [epoch, isRootCurrent]
  );

  // Leaves setup only while the confirmed business is listed under the current, settled opening.
  useEffect(() => {
    if (isCreatedWorkspaceListed && isEpochCurrent()) router.replace(AUTH_ROUTES.WORKSPACE_HOME);
  }, [isCreatedWorkspaceListed, isEpochCurrent, router]);

  // Builds the created-callback for this epoch; it does nothing unless the epoch is ready, still live, and the one that built it.
  const handleWorkspaceCreated = useCallback(
    (workspaceId: string) => {
      if (!isEpochCurrent()) return false;
      selectWorkspaceRef.current(workspaceId);
      setCreated({ identity: epoch.identity, workspaceId });
      return true;
    },
    [epoch, isEpochCurrent]
  );

  /** The shared sign-out lifecycle never replays an ambiguous mutation. */
  async function signOutSeller() {
    if (!guard.isLive()) return false;
    return guard.phase === 'unknown' || guard.phase === 'confirmed'
      ? guard.reconcile()
      : guard.signOut();
  }

  return (
    <SetupSessionContext.Provider value={readySessionId}>
      <OnboardingScreen
        key={identity}
        account={account}
        onSignOut={signOutSeller}
        signOutPhase={guard.phase}
        onWorkspaceCreated={handleWorkspaceCreated}
        userId={readyUserId}
      />
    </SetupSessionContext.Provider>
  );
}
