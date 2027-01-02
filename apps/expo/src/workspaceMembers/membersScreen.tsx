import { ApiError } from '@repo/api-client';
import { WorkspaceRole, type ManagedMember } from '@repo/contracts';
import { Banner, Box, Button, EmptyState, Screen, SkeletonRow, Text } from '@repo/ui';
import { useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { View } from 'react-native';

import { usePrivateReadVisit } from '@/providers/usePrivateReadVisit';
import { WORKSPACES_QUERY_KEY } from '@/workspaces/constants';
import { NoticeDialog } from '@/workspaces/noticeDialog';
import { focusStepHeading } from '@/workspaces/utils';

import { MEMBERS_COPY, ROLE_LABELS, ROLE_SUMMARIES } from './constants';
import { useMemberChange } from './hooks/useMemberChange';
import { useMemberManagement } from './hooks/useMemberManagement';
import { MemberRow } from './memberRow';
import type { MemberChangeOutcome, MemberOpening, PendingMemberAction } from './types';
import { describeMemberFailure, hasAnyAction, isWorkspaceAccessLost } from './utils';

export type MembersScreenProps = {
  workspaceId: string;
  /** Identifies the user, session, client, workspace and permissions this view was mounted for; the route remounts the screen when any of them changes. */
  scopeKey: string;
  /** False while the session or workspace selection is not settled; nothing private is shown or sent then. */
  ready: boolean;
  opening: MemberOpening | null;
  /** Actual native Team is read-only, regardless of a synthetic positive server write gate. */
  readOnly?: boolean;
  /** Explicit staged role-only view: no self, owner, removal or legacy dispatch. */
  roleOnly?: boolean;
  authorityError?: ReactNode;
  /** Called after the signed-in member leaves, so the host can switch workspace; the screen cannot decide where to go next. */
  onLeftWorkspace?: () => void;
};

type Notice = { tone: 'success' | 'error' | 'info'; message: string };

const OUTCOME_NOTICES: Record<Exclude<MemberChangeOutcome, 'left'>, string> = {
  role_changed: MEMBERS_COPY.roleChanged,
  removed: MEMBERS_COPY.memberRemoved,
};

/** Words the confirmation dialog uses for the chosen change, naming the person and what happens next. */
function describePendingAction(action: PendingMemberAction): {
  title: string;
  message: string;
  confirm: string;
} {
  const { member } = action;
  if (action.kind === 'role') {
    const own = member.isCurrent ? ' You are changing your own role.' : '';
    return {
      title: MEMBERS_COPY.roleChangeTitle,
      message: `Make ${member.displayName} ${ROLE_LABELS[action.role]}? They will be able to do ${ROLE_SUMMARIES[action.role]} as soon as you confirm.${own}`,
      confirm: MEMBERS_COPY.roleChangeConfirm,
    };
  }
  return member.isCurrent
    ? {
        title: MEMBERS_COPY.leaveTitle,
        message: MEMBERS_COPY.leaveConsequence,
        confirm: MEMBERS_COPY.leaveConfirm,
      }
    : {
        title: MEMBERS_COPY.removeTitle,
        message: `${member.displayName}: ${MEMBERS_COPY.removeConsequence}`,
        confirm: MEMBERS_COPY.removeConfirm,
      };
}

/** The access-denied view; it names nobody. */
function MembersDenied() {
  return (
    <Screen>
      <EmptyState description={MEMBERS_COPY.deniedDescription} title={MEMBERS_COPY.deniedTitle} />
    </Screen>
  );
}

/** The loading placeholder; its rows are hidden from assistive technology and announced once as a single busy element. */
function MembersLoadingBody() {
  return (
    <Box
      accessibilityLabel={MEMBERS_COPY.loadingLabel}
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessible
    >
      {[0, 1, 2].map((index) => (
        <SkeletonRow
          accessibilityElementsHidden
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          key={index}
        />
      ))}
    </Box>
  );
}

/**
 * Lets an authorised member see the team and change roles or remove members, with the server deciding every
 * change. Names, roles and controls appear only from a settled, successful roster of this visit; while it
 * loads, reloads or fails nothing from an earlier answer stays on screen. A real refusal closes the view and
 * any open confirmation, and every retained callback checks that the visit is still live before it acts.
 */
export function MembersScreen({
  workspaceId,
  scopeKey,
  ready,
  opening,
  readOnly = false,
  roleOnly = false,
  authorityError,
  onLeftWorkspace,
}: MembersScreenProps) {
  const queryClient = useQueryClient();
  const headingRef = useRef<View>(null);
  const [pending, setPending] = useState<PendingMemberAction | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [hasLeft, setHasLeft] = useState(false);
  const visit = usePrivateReadVisit(() => {
    setPending(null);
    setDialogError(null);
    setNotice(null);
    if (opening?.isCurrent())
      void queryClient.invalidateQueries({ queryKey: WORKSPACES_QUERY_KEY });
  });
  const roster = useMemberManagement({ scopeKey, workspaceId, ready, visit, opening });
  const { query } = roster;
  // The confirmation the live render holds; a handler retained from an older render never matches it.
  const livePending = useRef<PendingMemberAction | null>(null);
  const claimed = useRef<{
    action: PendingMemberAction;
    opening: MemberOpening;
    signal: AbortSignal;
  } | null>(null);
  useLayoutEffect(() => {
    livePending.current = pending;
  });
  /** Checks the exact still-displayed roster row and action, including the server rollout gate. */
  function mayDispatch(action: PendingMemberAction) {
    const row = query.data?.members.find((candidate) => candidate === action.member);
    return Boolean(
      !readOnly &&
      (!roleOnly ||
        (opening?.roleStage?.isCurrent() === true &&
          action.kind === 'role' &&
          !action.member.isCurrent &&
          action.member.role !== WorkspaceRole.OWNER &&
          action.role !== WorkspaceRole.OWNER)) &&
      roster.current() &&
      query.data?.writesEnabled &&
      row &&
      (action.kind === 'role' ? row.assignableRoles.includes(action.role) : row.canRemove)
    );
  }
  const change = useMemberChange({
    workspaceId,
    scopeKey,
    isActive: roster.isActive,
    currentSignal: roster.currentSignal,
    expectedMemberId: opening?.memberId,
    roleOnly,
    roleStage: opening?.roleStage,
    mayDispatch: (action) =>
      claimed.current?.action === action &&
      claimed.current.opening === opening &&
      claimed.current.signal === roster.currentSignal() &&
      livePending.current === action &&
      mayDispatch(action),
    onSettled: (action) => {
      if (claimed.current?.action === action) claimed.current = null;
    },
    onAccessLost: visit.refuse,
  });

  // A temporary readiness outage keeps the latch but lets no confirmation outlive the access it was opened under.
  if ((!ready || readOnly) && pending) setPending(null);

  /** Opens the confirmation for a role change; nothing is sent until the seller confirms. */
  function askToChangeRole(member: ManagedMember, role: WorkspaceRole) {
    const action: PendingMemberAction = { kind: 'role', member, role };
    if (claimed.current || !mayDispatch(action)) return;
    livePending.current = action;
    setNotice(null);
    setDialogError(null);
    setPending(action);
  }

  /** Opens the confirmation for removing a member, or for leaving when the member is the signed-in one. */
  function askToRemove(member: ManagedMember) {
    const action: PendingMemberAction = { kind: 'remove', member };
    if (claimed.current || !mayDispatch(action)) return;
    livePending.current = action;
    setNotice(null);
    setDialogError(null);
    setPending(action);
  }

  /** Closes the confirmation without sending anything. */
  function dismissDialog() {
    if (claimed.current || change.isPending || pending !== livePending.current) return;
    livePending.current = null;
    setPending(null);
    setDialogError(null);
  }

  /** Sends the confirmed change if this visit is still live; a late answer after the view retired changes nothing on screen. */
  function confirmChange() {
    if (
      !pending ||
      pending !== livePending.current ||
      claimed.current ||
      change.isPending ||
      !mayDispatch(pending)
    ) {
      return;
    }
    const signal = roster.currentSignal();
    if (!opening || !signal || signal.aborted) return;
    claimed.current = { action: pending, opening, signal };
    change.mutate(pending, {
      onSuccess: (outcome) => {
        if (!roster.isActive()) return;
        setPending(null);
        setDialogError(null);
        if (outcome === 'left') {
          setHasLeft(true);
          onLeftWorkspace?.();
        } else {
          setNotice({ tone: 'success', message: OUTCOME_NOTICES[outcome] });
        }
      },
      onError: (error) => {
        if (!roster.isActive()) return;
        if (isWorkspaceAccessLost(error)) {
          visit.refuse();
          return;
        }
        const failure = describeMemberFailure(error);
        if (roleOnly && (!(error instanceof ApiError) || error.status >= 500)) {
          setPending(null);
          setDialogError(null);
          setNotice({ tone: 'error', message: MEMBERS_COPY.roleOutcomeUnknown });
        } else if (failure.refreshed) {
          setPending(null);
          setDialogError(null);
          setNotice({ tone: 'error', message: failure.message });
        } else {
          setDialogError(failure.message);
        }
      },
    });
  }

  if (!ready && authorityError) return authorityError;
  if (hasLeft && ready) {
    return (
      <Screen>
        <EmptyState description={MEMBERS_COPY.leftDescription} title={MEMBERS_COPY.memberLeft} />
      </Screen>
    );
  }

  // A refusal wins over anything fetched earlier, so a removed member never keeps seeing the team.
  if (ready && visit.refused) {
    return <MembersDenied />;
  }

  // Only a settled, successful roster of a ready visit is shown: while loading, reloading or after a failed reload no names remain.
  const data = ready && opening && roster.visible && !visit.refused ? query.data : undefined;
  // A confirmation opened from an earlier roster cannot outlive it.
  if (!data && pending) setPending(null);
  const hasLoadFailed = ready && !data && query.isError;
  // The root screen and heading box stay mounted across loading, error and roster, so a focused heading survives a retry.
  const heading = (
    <Box className="gap-1" ref={headingRef} tabIndex={-1}>
      <Text accessibilityRole="header" variant="heading">
        {MEMBERS_COPY.title}
      </Text>
      {data ? <Text className="text-muted-foreground">{MEMBERS_COPY.subtitle}</Text> : null}
    </Box>
  );

  if (!data) {
    return (
      <Screen>
        {heading}
        {hasLoadFailed ? (
          <>
            {notice ? <Banner tone={notice.tone}>{notice.message}</Banner> : null}
            <Banner tone="error">
              {query.error instanceof ApiError
                ? MEMBERS_COPY.loadFailed
                : MEMBERS_COPY.networkFailed}
            </Banner>
            <Button
              label={MEMBERS_COPY.retry}
              onPress={() => {
                if (!roster.mayRetry()) return;
                // The button disappears while the list reloads, so focus moves to the heading first.
                focusStepHeading(headingRef.current, MEMBERS_COPY.loadingLabel);
                roster.retry();
              }}
              variant="secondary"
            />
          </>
        ) : (
          <MembersLoadingBody />
        )}
      </Screen>
    );
  }

  const { members } = data;
  const writesEnabled =
    !readOnly && data.writesEnabled && (!roleOnly || opening?.roleStage?.isCurrent() === true);
  const dialog = pending ? describePendingAction(pending) : null;
  const isBusy = change.isPending;

  return (
    <Screen>
      {heading}
      {notice ? (
        <Banner
          accessibilityLiveRegion={notice.tone === 'error' ? undefined : 'polite'}
          tone={notice.tone}
        >
          {notice.message}
        </Banner>
      ) : null}
      {members.length === 0 ? (
        <EmptyState description={MEMBERS_COPY.emptyDescription} title={MEMBERS_COPY.emptyTitle} />
      ) : null}
      <Box className="gap-3">
        {members.map((member) => (
          <MemberRow
            actionsEnabled={writesEnabled}
            roleOnly={roleOnly}
            disabled={isBusy}
            key={member.id}
            member={member}
            onChangeRole={askToChangeRole}
            onRemove={askToRemove}
          />
        ))}
      </Box>
      {members.length === 0 ||
      (roleOnly
        ? writesEnabled &&
          members.some(
            (member) =>
              !member.isCurrent &&
              member.role !== WorkspaceRole.OWNER &&
              member.assignableRoles.some((role) => role !== WorkspaceRole.OWNER)
          )
        : hasAnyAction(writesEnabled, members)) ? null : (
        <Text className="text-muted-foreground" variant="caption">
          {writesEnabled
            ? roleOnly
              ? MEMBERS_COPY.roleOnlyHint
              : MEMBERS_COPY.readOnlyHint
            : MEMBERS_COPY.writesDisabledHint}
        </Text>
      )}
      <NoticeDialog
        message={dialog?.message}
        onClose={dismissDialog}
        testID="member-confirm-dialog"
        title={dialog?.title ?? ''}
        visible={pending !== null}
      >
        <Box className="w-full gap-3">
          {dialogError ? <Banner tone="error">{dialogError}</Banner> : null}
          <Box className="flex-row flex-wrap justify-end gap-2">
            <Button
              disabled={isBusy}
              label={MEMBERS_COPY.cancel}
              onPress={dismissDialog}
              variant="ghost"
            />
            <Button
              label={isBusy ? MEMBERS_COPY.saving : (dialog?.confirm ?? '')}
              loading={isBusy}
              onPress={confirmChange}
            />
          </Box>
        </Box>
      </NoticeDialog>
    </Screen>
  );
}
