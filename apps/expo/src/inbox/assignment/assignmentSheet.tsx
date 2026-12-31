import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { authClient } from '@/lib/authClient';
import { useWorkspaceContext } from '@/shell/workspaceContext';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import { AssignmentSheetView } from './assignmentSheetView';
import type { AssignmentSheetProps, ScopedAssignmentSheetProps } from './types';
import { useAssignmentVisit } from './useAssignmentVisit';
import { useConversationAssignment } from './useConversationAssignment';

// One sheet bound to a single session, client, workspace, permission set and conversation. Its host remounts it when any of
// those change, so nothing it loaded, latched or retained can outlive the access it was loaded under.
function ScopedAssignmentSheet({
  api,
  workspaceId,
  conversationId,
  currentMemberId,
  scopeKey,
  permissions,
  ready,
  isOpen,
  onClose,
  onChanged,
}: ScopedAssignmentSheetProps) {
  const queryClient = useQueryClient();
  // A refused read or write tells the shell to re-read what the caller may do, once.
  const visit = useAssignmentVisit(() => {
    void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const state = useConversationAssignment({
    api,
    workspaceId,
    conversationId,
    currentMemberId,
    scopeKey,
    permissions,
    ready,
    isOpen,
    visit,
    onChanged,
    onClose,
  });

  return (
    <AssignmentSheetView
      canChange={state.canChange}
      isOpen={isOpen}
      onChoose={state.assign}
      onClose={state.requestClose}
      state={state}
    />
  );
}

// The assignment sheet for one conversation. It reads the signed-in session, the selected workspace and its permissions itself, and
// restarts a fresh, unshared sheet whenever the user, session, API client, workspace, permissions or conversation changes.
export function AssignmentSheet(props: AssignmentSheetProps) {
  const { api, conversationId, currentMemberId } = props;
  const { selectedWorkspace, isSelectionReady } = useWorkspaceContext();
  const { data, isPending, isRefetching, error } = authClient.useSession();
  const [binding, setBinding] = useState({ api, revision: 0 });
  const revision = binding.api === api ? binding.revision : binding.revision + 1;
  if (binding.api !== api) setBinding({ api, revision });
  const userId = data?.user?.id;
  const sessionId = data?.session?.id;
  // The session is coherent only when it settled, is not being refreshed, and belongs to the user it names.
  const isSessionCoherent =
    !isPending && !isRefetching && !error && !!userId && data?.session?.userId === userId;
  const ready = isSessionCoherent && isSelectionReady;
  if (!userId || !sessionId || !selectedWorkspace) return null;
  const { id: workspaceId, permissions } = selectedWorkspace;
  const scopeKey = JSON.stringify([
    userId,
    sessionId,
    revision,
    workspaceId,
    [...permissions].sort(),
    conversationId,
    currentMemberId,
  ]);
  return (
    <ScopedAssignmentSheet
      key={scopeKey}
      {...props}
      permissions={permissions}
      ready={ready}
      scopeKey={scopeKey}
      workspaceId={workspaceId}
    />
  );
}
