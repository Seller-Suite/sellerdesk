import type { ManagedMember, WorkspaceRole } from '@repo/contracts';

/** A change the seller has chosen and not yet confirmed. */
export type PendingMemberAction =
  | { kind: 'role'; member: ManagedMember; role: WorkspaceRole }
  | { kind: 'remove'; member: ManagedMember };

/** One failed member request in words the seller can act on; `refreshed` says the list was reloaded for them. */
export type MemberFailure = {
  message: string;
  refreshed: boolean;
};

/** What a finished change reports back to the screen. */
export type MemberChangeOutcome = 'role_changed' | 'removed' | 'left';

/** Exact current root/selection/member proof captured for one roster opening. */
export type MemberOpening = Readonly<{
  memberId: string;
  isCurrent: () => boolean;
  subscribe: (notify: () => void) => () => void;
  /** Only the explicitly staged role-only path may use this exact captured proof. */
  roleStage?: Readonly<{
    isCurrent: () => boolean;
    permissionFingerprint: string;
    currency: string | null;
  }>;
}>;
