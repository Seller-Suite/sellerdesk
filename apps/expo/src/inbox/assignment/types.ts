import type {
  AssignConversationInput,
  AssignConversationResult,
  ConversationAssignment,
  Permission,
  WorkspaceMember,
} from '@repo/contracts';

/** The workspace and conversation an assignment belongs to. */
export type AssignmentScope = {
  workspaceId: string;
  conversationId: string;
};

/** Everything a cache key of the sheet is built from. */
export type AssignmentKeyParts = AssignmentScope & {
  scopeKey: string;
  /** Unique to one mounted sheet, so two visits never share a cache entry. */
  instance: string;
};

type RequestOptions = { signal?: AbortSignal };

/** The calls the sheet needs; the screen builds it from the API clients and tests pass a synthetic one. */
export type InboxAssignmentApi = {
  getAssignment: (
    scope: AssignmentScope,
    options?: RequestOptions
  ) => Promise<ConversationAssignment>;
  listAssignableMembers: (
    workspaceId: string,
    options?: RequestOptions
  ) => Promise<WorkspaceMember[]>;
  changeAssignment: (
    scope: AssignmentScope,
    input: AssignConversationInput
  ) => Promise<AssignConversationResult>;
};

/** One choice in the sheet: a member, the unassigned choice, or a former member who still holds the conversation. */
export type AssigneeRow = {
  key: string;
  /** The member the row assigns; null assigns nobody. */
  memberId: string | null;
  title: string;
  subtitle: string;
  selected: boolean;
  /** A former member can be shown as the current handler but cannot be chosen again. */
  isUnavailable: boolean;
};

/** What the owning screen passes; the session, workspace and permissions are read from the app, never supplied by the caller. */
export type AssignmentSheetProps = {
  /** The API calls; a new instance is treated as a new client and restarts the sheet. */
  api: InboxAssignmentApi;
  conversationId: string;
  /** The signed-in member, used to label and sort the row that assigns the conversation to themselves. */
  currentMemberId: string;
  isOpen: boolean;
  onClose: () => void;
  /** Called after a committed change so the screen can refresh the inbox list and detail. */
  onChanged?: (result: AssignConversationResult) => void;
};

/** The sheet bound to one session, client, workspace, permission set and conversation; the host remounts it when any of them changes. */
export type ScopedAssignmentSheetProps = Omit<AssignmentSheetProps, 'conversationId'> & {
  conversationId: string;
  workspaceId: string;
  /** Identifies the access scope; it is part of every query key. */
  scopeKey: string;
  permissions: readonly Permission[];
  /** False while the session or the workspace selection is still settling. */
  ready: boolean;
};
