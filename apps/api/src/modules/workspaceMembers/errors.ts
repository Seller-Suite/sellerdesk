/** Why a member-administration request was refused; each kind maps to one HTTP outcome in the routes. */
export type MemberAdminErrorKind =
  | 'unauthenticated'
  | 'forbidden'
  | 'not_a_member'
  | 'workspace_unavailable'
  | 'member_not_found'
  | 'version_conflict'
  | 'last_owner_protected'
  | 'role_unchanged'
  | 'idempotency_conflict';

/** A refused member-administration request; the kind is safe to translate into a caller-facing answer. */
export class MemberAdminError extends Error {
  readonly kind: MemberAdminErrorKind;

  constructor(kind: MemberAdminErrorKind) {
    super(kind);
    this.name = 'MemberAdminError';
    this.kind = kind;
  }
}
