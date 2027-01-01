import { getWorkspaceWriteCapabilities, useApiClient } from '@repo/api-client';
import { Button, Text } from '@repo/ui';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, type ReactNode } from 'react';
import { View } from 'react-native';

import { MEMBER_PROOF_QUERY_ROOT } from './constants';
import { useVisitDenied } from './hooks';
import { withInboxRequestSignal } from './requestSignal';
import { receivedStrings } from './strings';
import type { InboxScope } from './types';
import { isMemberProofCurrent } from './utils';
import { InboxVisitClosedError, runInVisit, useInboxVisit } from './visit';

type MemberProofGateProps = {
  scope: Omit<InboxScope, 'memberId'>;
  children: (scope: InboxScope) => ReactNode;
  onProven?: () => void;
  pendingContent?: ReactNode;
};

// Proves which member this session is in the selected workspace before any conversation is read. The answer comes from the server
// for this session and workspace, must name the workspace the seller selected and grant inbox.read there, and is then named on every
// read so the server refuses a read that resolves to anyone else. Nothing below the gate renders, and nothing is read, until the
// proof settles; a real refusal latches the visit like any other read. The proof is kept for the whole visit, outside the inbox
// cache that a brief outage purges, so the open thread and filters survive a reconnect.
export function MemberProofGate({
  scope,
  children,
  onProven,
  pendingContent,
}: MemberProofGateProps) {
  const client = useApiClient();
  const visit = useInboxVisit();
  const denied = useVisitDenied();
  const { userId, workspaceId, visitId } = scope;
  const query = useQuery({
    queryKey: [MEMBER_PROOF_QUERY_ROOT, userId, workspaceId, visitId],
    enabled: !denied,
    gcTime: 0,
    staleTime: 0,
    retry: false,
    networkMode: 'always',
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) =>
      runInVisit(visit, async () => {
        const capability = await withInboxRequestSignal(
          signal,
          scope.commandOpening?.signal,
          (requestSignal) =>
            getWorkspaceWriteCapabilities(client, workspaceId, { signal: requestSignal })
        );
        if (signal.aborted || !visit.isOpen()) throw new InboxVisitClosedError();
        if (
          !isMemberProofCurrent(capability, workspaceId) ||
          (scope.permissionFingerprint !== undefined &&
            [...capability.permissions].sort().join(',') !== scope.permissionFingerprint)
        ) {
          visit.latchDenied();
          throw new Error('Workspace capability scope changed.');
        }
        if (visit.bindMember && !visit.bindMember(capability.memberId)) {
          visit.latchDenied();
          throw new InboxVisitClosedError();
        }
        return capability.memberId;
      }),
  });
  const proved = query.isSuccess && query.fetchStatus === 'idle' && !denied;
  useLayoutEffect(() => {
    if (proved && visit.isOpen()) onProven?.();
  }, [proved, visit, onProven]);
  // Once proved, the inbox itself shows a later refusal and drops what it cached, so the proof never takes that screen over.
  if (query.isSuccess && proved) return <>{children({ ...scope, memberId: query.data })}</>;
  if (denied)
    return (
      <View className="p-4" testID="inbox-access-changed">
        <Text accessibilityRole="alert">{receivedStrings.accessChanged}</Text>
      </View>
    );
  if (query.isError)
    return (
      <View className="gap-3 p-4" testID="inbox-member-proof-error">
        <Text accessibilityRole="alert">{receivedStrings.memberProofFailed}</Text>
        <Button
          label={receivedStrings.retry}
          onPress={() => {
            if (visit.isOpen()) void query.refetch();
          }}
        />
        {pendingContent}
      </View>
    );
  return (
    <View className="p-4" testID="inbox-loading">
      <Text accessibilityRole="progressbar">{receivedStrings.loadingInbox}</Text>
      {pendingContent}
    </View>
  );
}
