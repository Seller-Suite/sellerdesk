import type { Permission, WorkspaceRole } from '@repo/contracts';

export type RequestContext = {
  Variables: { requestId: string };
};

/** The verified account behind a request; role is the platform role, never a workspace role. */
export type SessionUser = { id: string; name: string; role: string };

/** Reads the signed-in, email-verified user from the request headers, or null. */
export type SessionUserReader = (headers: Headers) => Promise<SessionUser | null>;

export type AuthContext = {
  Variables: RequestContext['Variables'] & { user: SessionUser };
};

/** The caller's active membership in the workspace named by the request path. */
export type WorkspaceAccess = {
  workspaceId: string;
  memberId: string;
  role: WorkspaceRole;
  permissions: Permission[];
  /** Internal verified workspace currency; never released by default from this context. */
  currency?: string;
};

/** Finds the user's active membership in an active workspace, or null when there is none. */
export type WorkspaceMembershipFinder = (
  workspaceId: string,
  userId: string
) => Promise<{ memberId: string; role: WorkspaceRole; currency?: string } | null>;

export type WorkspaceContext = {
  Variables: AuthContext['Variables'] & { workspace: WorkspaceAccess };
};

/** Non-sensitive values that accompany an error code, such as a plan limit's key, limit and current count. */
export type ApiErrorDetails = Record<string, string | number>;
