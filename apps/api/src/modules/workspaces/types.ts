import type { CreateWorkspaceInput, WorkspaceListItem, WorkspaceMember } from '@repo/contracts';

import type {
  SessionUser,
  SessionUserReader,
  WorkspaceMembershipFinder,
} from '../../middleware/types';

export type CreateWorkspaceCommand = CreateWorkspaceInput & {
  user: SessionUser;
  /** Caller-chosen key that makes a retried create return the first workspace instead of a new one. */
  idempotencyKey?: string;
};

export type CreateWorkspaceResult =
  | { status: 'created'; workspace: WorkspaceListItem; replayed: boolean }
  | { status: 'limit_reached' };

export type WorkspacesDependencies = {
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  listWorkspaces: (userId: string) => Promise<WorkspaceListItem[]>;
  createWorkspace: (command: CreateWorkspaceCommand) => Promise<CreateWorkspaceResult>;
  listMembers: (workspaceId: string) => Promise<WorkspaceMember[]>;
};
