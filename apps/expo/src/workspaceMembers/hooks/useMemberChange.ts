import {
  ApiError,
  changeWorkspaceMemberRole,
  createScopedApiClient,
  getWorkspaceWriteCapabilities,
  createIdempotentRequestKeys,
  removeWorkspaceMember,
  useApiClient,
} from '@repo/api-client';
import { WorkspaceRole } from '@repo/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import type { MemberChangeOutcome, MemberOpening, PendingMemberAction } from '../types';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';

import {
  describeMemberFailure,
  isWorkspaceAccessLost,
  memberManagementScopeKey,
  toChangePayload,
} from '../utils';

/**
 * Sends one confirmed member change. The same intended change keeps one idempotency key, so a retry after a
 * dropped connection returns the first outcome instead of repeating it; a changed intent gets a new key. It
 * never retries by itself. It reloads (only while the visit is active and ready) the roster after a confirmed change or any answer that means the list
 * was out of date; a failure that may be retried leaves the list and the retained confirmation alone.
 */
export function useMemberChange({
  workspaceId,
  scopeKey,
  isActive,
  currentSignal,
  expectedMemberId,
  roleOnly = false,
  roleStage,
  mayDispatch,
  onSettled,
  onAccessLost,
}: {
  workspaceId: string;
  scopeKey: string;
  /** Live check that the view, session readiness and visit are still current when an answer arrives. */
  isActive: () => boolean;
  currentSignal: () => AbortSignal | undefined;
  expectedMemberId: string | undefined;
  roleOnly?: boolean;
  roleStage?: MemberOpening['roleStage'];
  mayDispatch: (action: PendingMemberAction) => boolean;
  onSettled: (action: PendingMemberAction) => void;
  onAccessLost: () => void;
}) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const keys = useRef(createIdempotentRequestKeys());

  return useMutation<MemberChangeOutcome, unknown, PendingMemberAction>({
    mutationFn: async (action) => {
      if (!isActive() || !mayDispatch(action)) throw new Error('Member action retired.');
      const payload = toChangePayload(action);
      const idempotencyKey = keys.current.keyFor(payload);
      const scope = { workspaceId, memberId: action.member.id };
      const signal = currentSignal();
      const options = { idempotencyKey, signal, expectedMemberId };
      let outcome: MemberChangeOutcome;
      // The mutation engine can invoke this after the confirmation event has retired.
      if (
        !expectedMemberId ||
        !signal ||
        signal.aborted ||
        currentSignal() !== signal ||
        !isActive() ||
        !mayDispatch(action)
      )
        throw new Error('Member action retired.');
      if (action.kind === 'role') {
        if (roleOnly) {
          const live = () =>
            roleStage?.isCurrent() === true &&
            !signal.aborted &&
            currentSignal() === signal &&
            isActive() &&
            mayDispatch(action);
          if (
            !live() ||
            !roleStage ||
            action.member.isCurrent ||
            action.member.role === WorkspaceRole.OWNER ||
            action.role === WorkspaceRole.OWNER
          )
            throw new Error('Staged member role action retired.');
          // One fresh canonical no-store capability read without retiring the roster review.
          // The scoped client protects both held native credentials and the actual dispatch/decode.
          const scoped = createScopedApiClient(client, live);
          if (!scoped) throw new Error('Staged member role action unavailable.');
          const fresh = await getWorkspaceWriteCapabilities(scoped, workspaceId, { signal });
          if (!live()) throw new Error('Staged member role action retired.');
          if (
            fresh.memberId !== expectedMemberId ||
            fresh.currency !== roleStage.currency ||
            fresh.permissions.slice().sort().join(',') !== roleStage.permissionFingerprint ||
            !fresh.permissions.includes('members.manage')
          )
            throw new ApiError(404, 'workspace_not_found', 'Team access changed.');
          const result = await changeWorkspaceMemberRole(
            scoped,
            scope,
            { role: action.role, expectedVersion: action.member.version },
            options
          );
          if (
            !live() ||
            result.previousRole !== action.member.role ||
            result.member.version === action.member.version
          )
            throw new Error('Staged member role outcome not confirmed.');
        } else {
          await changeWorkspaceMemberRole(
            client,
            scope,
            { role: action.role, expectedVersion: action.member.version },
            options
          );
        }
        outcome = 'role_changed';
      } else {
        if (roleOnly) throw new Error('Removal is unavailable in the role-only stage.');
        const result = await removeWorkspaceMember(
          client,
          scope,
          { expectedVersion: action.member.version },
          options
        );
        outcome = result.outcome;
      }
      // Only a confirmed answer releases the key; a failed attempt keeps it for the retry.
      keys.current.release(payload, idempotencyKey);
      return outcome;
    },
    retry: false,
    networkMode: 'always',
    // A change to the signed-in member's own role or membership changes their permissions and workspace list.
    onSuccess: (outcome, action) => {
      // A late answer for a view that has retired, lost readiness or been refused reloads nothing.
      if (!isActive()) return;
      if (action.member.isCurrent) {
        void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
      }
      // After leaving there is no roster left to reload.
      if (outcome !== 'left') {
        void queryClient.invalidateQueries({ queryKey: memberManagementScopeKey(scopeKey) });
      }
    },
    onError: (error) => {
      if (isWorkspaceAccessLost(error)) onAccessLost();
      if (
        isActive() &&
        (describeMemberFailure(error).refreshed ||
          (roleOnly && (!(error instanceof ApiError) || error.status >= 500)))
      ) {
        void queryClient.invalidateQueries({ queryKey: memberManagementScopeKey(scopeKey) });
      }
    },
    onSettled: (_data, _error, action) => onSettled(action),
  });
}
